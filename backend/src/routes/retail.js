const express = require('express');
const { PrismaClient } = require('@prisma/client');

const router = express.Router();
const prisma = new PrismaClient();

const tenantOf = (req) => req.tenantId || req.tenant?.id;
const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
const IN_TYPES = ['PURCHASE', 'RETURN_IN', 'ADJUSTMENT_IN', 'OPENING_STOCK'];
const OUT_TYPES = ['SALE', 'RETURN', 'ADJUSTMENT_OUT', 'DAMAGE'];

function generateReceiptNo() {
  const now = new Date();
  const ymd = `${now.getFullYear()}${String(now.getMonth() + 1).padStart(2, '0')}${String(now.getDate()).padStart(2, '0')}`;
  const rand = Math.random().toString(36).slice(2, 7).toUpperCase();
  return `SALE-${ymd}-${rand}`;
}

// GET /api/retail/products
router.get('/products', async (req, res) => {
  try {
    const products = await prisma.product.findMany({
      where: { tenantId: tenantOf(req), isActive: true },
      orderBy: { name: 'asc' }
    });
    res.json({ success: true, data: products });
  } catch (error) {
    console.error(error);
    res.status(500).json({ success: false, error: 'Failed to fetch products' });
  }
});

// POST /api/retail/products
router.post('/products', async (req, res) => {
  try {
    const tenantId = tenantOf(req);
    const b = req.body || {};
    if (!b.name) return res.status(400).json({ success: false, error: 'Product name is required' });
    const sellingPrice = Number(b.sellingPrice ?? b.price ?? 0);
    const product = await prisma.product.create({
      data: {
        tenantId,
        name: b.name,
        sku: b.sku || null,
        barcode: b.barcode || null,
        description: b.description || null,
        category: b.category || 'General',
        unit: b.unit || 'pcs',
        buyingPrice: Number(b.buyingPrice || 0),
        sellingPrice,
        price: sellingPrice,
        vatRate: Number(b.vatRate ?? 16),
        stock: Math.round(Number(b.stock || 0)),
        lowStockAt: Math.round(Number(b.lowStockAt ?? 10)),
        isActive: true
      }
    });
    res.status(201).json({ success: true, data: product });
  } catch (err) {
    if (err.code === 'P2002') return res.status(400).json({ success: false, error: 'SKU already exists' });
    res.status(400).json({ success: false, error: err.message });
  }
});

// PATCH /api/retail/products/:id — update product
router.patch('/products/:id', async (req, res) => {
  try {
    const tenantId = tenantOf(req);
    const existing = await prisma.product.findFirst({ where: { id: req.params.id, tenantId } });
    if (!existing) return res.status(404).json({ success: false, error: 'Product not found' });
    const b = req.body || {};
    const data = {};
    if (b.name !== undefined) data.name = b.name;
    if (b.sku !== undefined) data.sku = b.sku || null;
    if (b.barcode !== undefined) data.barcode = b.barcode || null;
    if (b.description !== undefined) data.description = b.description || null;
    if (b.category !== undefined) data.category = b.category || 'General';
    if (b.unit !== undefined) data.unit = b.unit || 'pcs';
    if (b.buyingPrice !== undefined) data.buyingPrice = Number(b.buyingPrice || 0);
    if (b.sellingPrice !== undefined || b.price !== undefined) {
      const sellingPrice = Number(b.sellingPrice ?? b.price ?? 0);
      data.sellingPrice = sellingPrice;
      data.price = sellingPrice;
    }
    if (b.vatRate !== undefined) data.vatRate = Number(b.vatRate || 0);
    if (b.stock !== undefined) data.stock = Math.round(Number(b.stock || 0));
    if (b.lowStockAt !== undefined) data.lowStockAt = Math.round(Number(b.lowStockAt || 0));
    if (b.isActive !== undefined) data.isActive = !!b.isActive;
    const product = await prisma.product.update({ where: { id: existing.id }, data });
    res.json({ success: true, data: product });
  } catch (err) {
    if (err.code === 'P2002') return res.status(400).json({ success: false, error: 'SKU already exists' });
    res.status(400).json({ success: false, error: err.message });
  }
});

// DELETE /api/retail/products/:id — soft delete
router.delete('/products/:id', async (req, res) => {
  try {
    const tenantId = tenantOf(req);
    const existing = await prisma.product.findFirst({ where: { id: req.params.id, tenantId } });
    if (!existing) return res.status(404).json({ success: false, error: 'Product not found' });
    await prisma.product.update({ where: { id: existing.id }, data: { isActive: false } });
    res.json({ success: true });
  } catch (err) {
    res.status(400).json({ success: false, error: err.message });
  }
});

// POST /api/retail/stock/adjust — stock adjustment
router.post('/stock/adjust', async (req, res) => {
  try {
    const tenantId = tenantOf(req);
    const { productId, qty, type = 'ADJUSTMENT_IN', notes } = req.body || {};
    if (!productId || qty === undefined) return res.status(400).json({ success: false, error: 'productId and qty required' });
    const product = await prisma.product.findFirst({ where: { id: productId, tenantId } });
    if (!product) return res.status(404).json({ success: false, error: 'Product not found' });
    const movementType = OUT_TYPES.includes(type) || IN_TYPES.includes(type) ? type : 'ADJUSTMENT';
    const quantity = Math.abs(Math.round(Number(qty)));

    const updated = await prisma.$transaction(async (tx) => {
      let newStock;
      if (movementType === 'OPENING_STOCK') {
        newStock = quantity;
      } else if (IN_TYPES.includes(movementType)) {
        newStock = (product.stock || 0) + quantity;
      } else {
        newStock = Math.max(0, (product.stock || 0) - quantity);
      }
      const p = await tx.product.update({ where: { id: product.id }, data: { stock: newStock } });
      await tx.stockMovement.create({ data: { productId: product.id, type: movementType, qty: quantity, reason: notes || movementType } });
      return p;
    });

    res.json({ success: true, data: updated, newStock: updated.stock });
  } catch (err) { res.status(500).json({ success: false, error: err.message }); }
});

// POST /api/retail/sales
router.post('/sales', async (req, res) => {
  const tenantId = tenantOf(req);
  const body = req.body || {};
  const items = body.items;
  if (!Array.isArray(items) || items.length === 0) {
    return res.status(400).json({ success: false, error: 'No items in cart' });
  }

  try {
    const productIds = [...new Set(items.map(i => i.productId).filter(Boolean))];
    const products = await prisma.product.findMany({ where: { id: { in: productIds }, tenantId } });
    const productMap = Object.fromEntries(products.map(p => [p.id, p]));
    for (const item of items) {
      if (!item.productId || !productMap[item.productId]) {
        return res.status(400).json({ success: false, error: `Product not found: ${item.productId || 'unknown'}` });
      }
    }

    let customer = null;
    if (body.customerId) {
      customer = await prisma.customer.findFirst({ where: { id: body.customerId, tenantId } });
    }

    const paymentMethod = String(body.paymentMethod || 'CASH').toUpperCase();
    const preparedItems = items.map((item) => {
      const product = productMap[item.productId];
      const qty = Math.max(1, Math.round(Number(item.qty ?? item.quantity ?? 1)));
      const unitPrice = Number(item.unitPrice ?? item.price ?? product.sellingPrice ?? product.price ?? 0);
      const discount = Number(item.discount || 0);
      const vatRate = Number(item.vatRate ?? product.vatRate ?? 16);
      const lineSubtotal = round2(qty * unitPrice * (1 - discount / 100));
      const vatAmount = round2(lineSubtotal * (vatRate / (100 + vatRate)));
      if (qty > Number(product.stock || 0)) {
        const err = new Error(`Insufficient stock for ${product.name}. Available: ${product.stock || 0}`);
        err.status = 400;
        throw err;
      }
      return {
        productId: product.id,
        productName: product.name,
        qty,
        unitPrice: round2(unitPrice),
        discount,
        vatRate,
        subtotal: lineSubtotal,
        vatAmount
      };
    });

    const subtotal = round2(preparedItems.reduce((s, i) => s + i.subtotal, 0));
    const globalDiscount = round2(Math.min(Math.max(0, Number(body.discount || 0)), subtotal));
    const total = round2(Math.max(0, subtotal - globalDiscount));
    const vatAmount = round2(preparedItems.reduce((s, i) => s + i.vatAmount, 0));
    const receiptNo = generateReceiptNo();
    const customerPhone = body.customerPhone || customer?.phone || null;
    const customerName = body.customerName || customer?.name || null;

    const sale = await prisma.$transaction(async (tx) => {
      const newSale = await tx.sale.create({
        data: {
          tenantId,
          receiptNo,
          subtotal,
          discount: globalDiscount,
          vatAmount,
          total,
          customerId: customer?.id || null,
          customerName,
          customerPhone,
          paymentMethod,
          mpesaRef: body.mpesaRef || null,
          note: body.note || null,
          status: 'COMPLETED',
          items: {
            create: preparedItems.map(i => ({
              productId: i.productId,
              productName: i.productName,
              qty: i.qty,
              quantity: i.qty,
              unitPrice: i.unitPrice,
              price: i.unitPrice,
              discount: i.discount,
              vatRate: i.vatRate,
              subtotal: i.subtotal
            }))
          }
        }
      });

      for (const item of preparedItems) {
        await tx.product.update({
          where: { id: item.productId },
          data: { stock: { decrement: item.qty } }
        });
        await tx.stockMovement.create({
          data: { productId: item.productId, type: 'SALE', qty: item.qty, reason: 'Sale: ' + receiptNo }
        });
      }

      if (paymentMethod === 'CREDIT' && customer) {
        await tx.creditSale.create({
          data: {
            tenantId,
            customerId: customer.id,
            saleId: newSale.id,
            amount: total,
            amountPaid: 0,
            balance: total,
            status: 'PENDING',
            notes: body.note || `Credit sale ${receiptNo}`
          }
        });
        await tx.customer.update({
          where: { id: customer.id },
          data: {
            creditBalance: { increment: total },
            totalPurchases: { increment: total },
            totalRevenue: { increment: total }
          }
        });
      } else if (customer) {
        await tx.customer.update({
          where: { id: customer.id },
          data: {
            totalPurchases: { increment: total },
            totalRevenue: { increment: total }
          }
        });
      }

      await tx.etimsLog.create({
        data: { saleId: newSale.id, status: 'pending', cuin: null }
      });

      return newSale;
    });

    const receipt = await prisma.sale.findUnique({
      where: { id: sale.id },
      include: { items: { include: { product: true } } }
    });

    res.status(201).json({
      success: true,
      saleId: sale.id,
      data: { ...receipt, stkCheckoutId: null },
      message: paymentMethod === 'MPESA' ? 'Sale completed' : 'Sale completed successfully'
    });
  } catch (error) {
    console.error('Sale error:', error.message);
    res.status(error.status || 500).json({ success: false, error: error.status ? error.message : 'Sale failed - transaction rolled back' });
  }
});

// POST /api/retail/sales/:id/refund
router.post('/sales/:id/refund', async (req, res) => {
  try {
    const tenantId = tenantOf(req);
    const sale = await prisma.sale.findFirst({ where: { id: req.params.id, tenantId }, include: { items: true } });
    if (!sale) return res.status(404).json({ success: false, error: 'Sale not found' });
    if (sale.status === 'REFUNDED') return res.status(400).json({ success: false, error: 'Already refunded' });
    await prisma.$transaction(async (tx) => {
      await tx.sale.update({ where: { id: sale.id }, data: { status: 'REFUNDED' } });
      for (const item of sale.items) {
        const qty = Math.abs(item.qty || item.quantity || 0);
        if (!qty) continue;
        const product = await tx.product.findFirst({ where: { id: item.productId, tenantId } });
        if (!product) continue;
        await tx.product.update({ where: { id: item.productId }, data: { stock: { increment: qty } } });
        await tx.stockMovement.create({ data: { productId: item.productId, type: 'RETURN_IN', qty, reason: 'Refund: ' + (sale.receiptNo || sale.id) } });
      }
    });
    res.json({ success: true, message: 'Refund processed for ' + (sale.receiptNo || sale.id) });
  } catch (err) { res.status(500).json({ success: false, error: err.message }); }
});

// GET /api/retail/reports/summary
router.get('/reports/summary', async (req, res) => {
  try {
    const tenantId = tenantOf(req);
    const now = new Date();
    const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const monthStart = new Date(now.getFullYear(), now.getMonth(), 1);

    const [todaySales, monthSales, products] = await Promise.all([
      prisma.sale.aggregate({
        where: { tenantId, createdAt: { gte: todayStart }, status: 'COMPLETED' },
        _sum: { total: true }, _count: true
      }),
      prisma.sale.aggregate({
        where: { tenantId, createdAt: { gte: monthStart }, status: 'COMPLETED' },
        _sum: { total: true }, _count: true
      }),
      prisma.product.findMany({
        where: { tenantId, isActive: true },
        select: { id: true, name: true, sku: true, stock: true, lowStockAt: true }
      })
    ]);

    const lowStock = products
      .filter(p => (p.stock || 0) <= (p.lowStockAt || 10))
      .sort((a, b) => (a.stock || 0) - (b.stock || 0));

    res.json({
      success: true,
      data: {
        today: { revenue: todaySales._sum.total || 0, transactions: todaySales._count || 0 },
        month: { revenue: monthSales._sum.total || 0, transactions: monthSales._count || 0 },
        lowStock
      }
    });
  } catch (err) {
    console.error('Summary error:', err.message);
    res.status(500).json({ success: false, error: err.message });
  }
});

// GET /api/retail/sales
router.get('/sales', async (req, res) => {
  try {
    const tenantId = tenantOf(req);
    const { page = 1, limit = 20, from, to, method } = req.query;
    const where = { tenantId };
    if (from || to) {
      where.createdAt = {};
      if (from) where.createdAt.gte = new Date(from);
      if (to) {
        const toDate = /^\d{4}-\d{2}-\d{2}$/.test(String(to)) ? new Date(`${to}T23:59:59.999`) : new Date(to);
        where.createdAt.lte = toDate;
      }
    }
    if (method) where.paymentMethod = String(method).toUpperCase();
    const take = parseInt(limit) || 20;
    const currentPage = parseInt(page) || 1;
    const [sales, total] = await Promise.all([
      prisma.sale.findMany({
        where,
        include: { items: { include: { product: true } }, customer: { select: { id: true, name: true, phone: true } } },
        orderBy: { createdAt: 'desc' },
        take,
        skip: (currentPage - 1) * take
      }),
      prisma.sale.count({ where })
    ]);
    const data = sales.map(s => ({
      ...s,
      items: (s.items || []).map(i => ({
        ...i,
        qty: i.qty || i.quantity || 0,
        quantity: i.quantity || i.qty || 0,
        unitPrice: i.unitPrice || i.price || 0,
        productName: i.productName || i.product?.name || 'Product'
      }))
    }));
    res.json({ success: true, data, total });
  } catch (err) { res.status(500).json({ success: false, error: err.message }); }
});

module.exports = router;
