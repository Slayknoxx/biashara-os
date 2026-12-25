const express = require('express');
const router = express.Router();
const { PrismaClient } = require('@prisma/client');
const prisma = new PrismaClient();

const tenantOf = (req) => req.tenantId || req.tenant?.id;
const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
const cleanText = (v) => (typeof v === 'string' ? v.trim() : v);
const PO_STATUSES = ['DRAFT', 'ORDERED', 'PARTIAL', 'RECEIVED', 'CANCELLED'];

router.get('/', async (req, res) => {
  try {
    const suppliers = await prisma.supplier.findMany({
      where: { tenantId: tenantOf(req), isActive: true },
      include: { _count: { select: { orders: true } } },
      orderBy: { name: 'asc' }
    });
    res.json({ success: true, data: suppliers });
  } catch (err) { res.status(500).json({ success: false, error: 'Failed to load suppliers' }); }
});

router.post('/', async (req, res) => {
  try {
    const tenantId = tenantOf(req);
    const b = req.body || {};
    const name = cleanText(b.name || '');
    if (!name) return res.status(400).json({ success: false, error: 'Supplier name is required' });
    const s = await prisma.supplier.create({
      data: {
        tenantId,
        code: cleanText(b.code || '') || null,
        name,
        phone: cleanText(b.phone || '') || '',
        email: cleanText(b.email || '') || null,
        address: cleanText(b.address || '') || null,
        kraPin: cleanText(b.kraPin || '') || null,
        contactName: cleanText(b.contactName || '') || null,
        paymentTerms: b.paymentTerms !== undefined && b.paymentTerms !== null && b.paymentTerms !== '' ? String(b.paymentTerms) : null
      }
    });
    res.json({ success: true, data: s });
  } catch (err) { res.status(400).json({ success: false, error: err.message }); }
});

// Purchase Orders
router.get('/orders', async (req, res) => {
  try {
    const tenantId = tenantOf(req);
    const { status } = req.query;
    const where = { tenantId };
    if (status) {
      if (!PO_STATUSES.includes(String(status))) {
        return res.status(400).json({ success: false, error: 'Invalid order status' });
      }
      where.status = String(status);
    }
    const orders = await prisma.purchaseOrder.findMany({
      where,
      include: { supplier: true, items: true },
      orderBy: { createdAt: 'desc' }
    });
    res.json({ success: true, data: orders });
  } catch (err) { res.status(500).json({ success: false, error: 'Failed to load purchase orders' }); }
});

router.post('/orders', async (req, res) => {
  try {
    const tenantId = tenantOf(req);
    const { supplierId, items, notes } = req.body || {};
    if (!supplierId) return res.status(400).json({ success: false, error: 'Supplier is required' });
    if (!Array.isArray(items) || items.length === 0) {
      return res.status(400).json({ success: false, error: 'At least one item is required' });
    }
    const supplier = await prisma.supplier.findFirst({ where: { id: supplierId, tenantId } });
    if (!supplier) return res.status(400).json({ success: false, error: 'Supplier not found' });

    const productIds = [...new Set(items.map(i => i.productId).filter(Boolean))];
    const products = productIds.length
      ? await prisma.product.findMany({ where: { id: { in: productIds }, tenantId } })
      : [];
    const productMap = Object.fromEntries(products.map(p => [p.id, p]));

    const preparedItems = items.map((i) => {
      const qty = Number(i.qty);
      const unitCost = Number(i.unitCost);
      if (!Number.isFinite(qty) || qty <= 0) {
        const err = new Error('Item quantity must be greater than 0');
        err.status = 400;
        throw err;
      }
      if (!Number.isFinite(unitCost) || unitCost < 0) {
        const err = new Error('Item unit cost must be a non-negative number');
        err.status = 400;
        throw err;
      }
      if (i.productId && !productMap[i.productId]) {
        const err = new Error('Product not found');
        err.status = 400;
        throw err;
      }
      const productName = cleanText(i.productName || '') || productMap[i.productId]?.name || '';
      if (!productName) {
        const err = new Error('Item product name is required');
        err.status = 400;
        throw err;
      }
      return {
        productId: i.productId || null,
        productName,
        qty,
        unitCost,
        subtotal: round2(qty * unitCost)
      };
    });

    const subtotal = round2(preparedItems.reduce((s, i) => s + i.subtotal, 0));
    const vatAmount = round2(subtotal * 0.16);
    const total = round2(subtotal + vatAmount);
    const orderNo = 'PO-' + Date.now().toString().slice(-8);
    const order = await prisma.purchaseOrder.create({
      data: {
        tenantId,
        supplierId,
        orderNo,
        poNumber: orderNo,
        status: 'DRAFT',
        subtotal,
        taxAmount: vatAmount,
        vatAmount,
        total,
        balance: total,
        amountPaid: 0,
        notes: cleanText(notes) || '',
        items: { create: preparedItems }
      },
      include: { supplier: true, items: true }
    });
    res.json({ success: true, data: order });
  } catch (err) { res.status(err.status || 500).json({ success: false, error: err.message }); }
});

// Mark order as received — auto-increment stock
router.patch('/orders/:id/receive', async (req, res) => {
  try {
    const tenantId = tenantOf(req);
    const order = await prisma.purchaseOrder.findFirst({
      where: { id: req.params.id, tenantId },
      include: { items: true }
    });
    if (!order) return res.status(404).json({ success: false, error: 'Order not found' });
    if (order.status === 'RECEIVED') return res.status(400).json({ success: false, error: 'Order already received' });
    if (order.status === 'CANCELLED') return res.status(400).json({ success: false, error: 'Cannot receive a cancelled order' });

    await prisma.$transaction(async (tx) => {
      for (const item of order.items) {
        const qty = Math.max(0, Math.round(Number(item.qty) || 0));
        if (item.productId && qty > 0) {
          const updated = await tx.product.updateMany({
            where: { id: item.productId, tenantId },
            data: { stock: { increment: qty }, buyingPrice: item.unitCost }
          });
          if (updated.count > 0) {
            await tx.stockMovement.create({
              data: { productId: item.productId, type: 'PURCHASE', qty, reason: 'PO: ' + (order.poNumber || order.orderNo || order.id) }
            });
          }
        }
        await tx.purchaseOrderItem.update({ where: { id: item.id }, data: { receivedQty: item.qty } });
      }
      await tx.purchaseOrder.update({
        where: { id: order.id },
        data: { status: 'RECEIVED', deliveredAt: new Date() }
      });
    });
    res.json({ success: true, message: 'Order marked as received' });
  } catch (err) { res.status(500).json({ success: false, error: err.message }); }
});

module.exports = router;
