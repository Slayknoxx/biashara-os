const express = require('express');
const router = express.Router();
const { PrismaClient } = require('@prisma/client');
const prisma = new PrismaClient();

const tenantOf = (req) => req.tenantId || req.tenant?.id;
const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
const cleanText = (v) => (typeof v === 'string' ? v.trim() : v);
const toNumber = (v, fallback = 0) => {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
};
const IN_TYPES = ['PURCHASE', 'RETURN_IN', 'ADJUSTMENT_IN', 'OPENING_STOCK'];
const OUT_TYPES = ['SALE', 'RETURN', 'ADJUSTMENT_OUT', 'DAMAGE'];

async function findDuplicateSku(tenantId, sku, excludeId) {
  const clean = String(sku || '').trim();
  if (!clean) return null;
  return prisma.product.findFirst({
    where: {
      tenantId,
      isActive: true,
      sku: { equals: clean, mode: 'insensitive' },
      ...(excludeId ? { NOT: { id: excludeId } } : {})
    }
  });
}

// ─── WAREHOUSES ───────────────────────────────────────────────────────────────
router.get('/warehouses', async (req, res) => {
  try {
    const warehouses = await prisma.warehouse.findMany({
      where: { tenantId: tenantOf(req) },
      orderBy: { name: 'asc' }
    });
    res.json({ success: true, data: warehouses });
  } catch (err) { res.status(500).json({ success: false, error: err.message }); }
});

router.post('/warehouses', async (req, res) => {
  try {
    const { name, location, isDefault } = req.body;
    if (!name) return res.status(400).json({ success: false, error: 'Name is required' });
    const wh = await prisma.warehouse.create({
      data: { tenantId: tenantOf(req), name, location: location || '', isDefault: isDefault || false }
    });
    res.json({ success: true, data: wh });
  } catch (err) { res.status(500).json({ success: false, error: err.message }); }
});

router.patch('/warehouses/:id', async (req, res) => {
  try {
    const tenantId = tenantOf(req);
    const existing = await prisma.warehouse.findFirst({ where: { id: req.params.id, tenantId } });
    if (!existing) return res.status(404).json({ success: false, error: 'Warehouse not found' });
    const { name, location, isDefault, isActive } = req.body;
    const wh = await prisma.warehouse.update({
      where: { id: existing.id },
      data: {
        ...(name !== undefined ? { name } : {}),
        ...(location !== undefined ? { location } : {}),
        ...(isDefault !== undefined ? { isDefault: !!isDefault } : {}),
        ...(isActive !== undefined ? { isActive: !!isActive } : {})
      }
    });
    res.json({ success: true, data: wh });
  } catch (err) { res.status(400).json({ success: false, error: err.message }); }
});

// ─── PRODUCTS ─────────────────────────────────────────────────────────────────
router.get('/products', async (req, res) => {
  try {
    const { search, category, lowStock, page = 1, limit = 50 } = req.query;
    const baseWhere = { tenantId: tenantOf(req), isActive: true };
    if (category) baseWhere.category = category;
    if (search) baseWhere.OR = [
      { name: { contains: search, mode: 'insensitive' } },
      { sku: { contains: search, mode: 'insensitive' } },
      { barcode: { contains: search, mode: 'insensitive' } }
    ];
    const take = Math.min(500, Math.max(1, parseInt(limit) || 50));
    const currentPage = Math.max(1, parseInt(page) || 1);
    if (lowStock === 'true') {
      const all = await prisma.product.findMany({ where: baseWhere, orderBy: { name: 'asc' } });
      const filtered = all.filter(p => (p.stock || 0) <= (p.lowStockAt || 10));
      const result = filtered.slice((currentPage - 1) * take, currentPage * take);
      return res.json({ success: true, data: result, total: filtered.length });
    }
    const [products, total] = await Promise.all([
      prisma.product.findMany({
        where: baseWhere,
        orderBy: { name: 'asc' },
        take,
        skip: (currentPage - 1) * take
      }),
      prisma.product.count({ where: baseWhere })
    ]);
    res.json({ success: true, data: products, total });
  } catch (err) { res.status(500).json({ success: false, error: err.message }); }
});

router.post('/products', async (req, res) => {
  try {
    const tenantId = tenantOf(req);
    const b = req.body || {};
    const name = cleanText(b.name || '');
    if (!name) return res.status(400).json({ success: false, error: 'Product name is required' });
    const sku = cleanText(b.sku || '') || null;
    const duplicate = await findDuplicateSku(tenantId, sku);
    if (duplicate) {
      return res.status(400).json({ success: false, error: `SKU "${sku}" already exists in your product list` });
    }
    const sellingPrice = Math.max(0, toNumber(b.sellingPrice ?? b.price ?? 0));
    const openingStock = Math.max(0, Math.round(toNumber(b.stock ?? b.openingStock ?? 0)));
    const product = await prisma.$transaction(async (tx) => {
      const p = await tx.product.create({
        data: {
          tenantId,
          name,
          sku,
          barcode: cleanText(b.barcode || '') || null,
          description: cleanText(b.description || '') || null,
          category: cleanText(b.category || '') || 'General',
          unit: cleanText(b.unit || '') || 'pcs',
          buyingPrice: Math.max(0, toNumber(b.buyingPrice ?? 0)),
          sellingPrice,
          price: sellingPrice,
          vatRate: Math.min(100, Math.max(0, toNumber(b.vatRate ?? 16))),
          stock: openingStock,
          lowStockAt: Math.max(0, Math.round(toNumber(b.lowStockAt ?? 10))),
          isActive: true
        }
      });
      if (openingStock > 0) {
        await tx.stockMovement.create({
          data: { productId: p.id, type: 'OPENING_STOCK', qty: openingStock, reason: 'Opening stock' }
        });
      }
      return p;
    });
    res.json({ success: true, data: product });
  } catch (err) {
    if (err.code === 'P2002') return res.status(400).json({ success: false, error: 'SKU already exists' });
    res.status(400).json({ success: false, error: err.message });
  }
});

router.patch('/products/:id', async (req, res) => {
  try {
    const tenantId = tenantOf(req);
    const existing = await prisma.product.findFirst({ where: { id: req.params.id, tenantId } });
    if (!existing) return res.status(404).json({ success: false, error: 'Product not found' });
    const b = req.body || {};
    const data = {};
    if (b.name !== undefined) {
      const name = cleanText(b.name || '');
      if (!name) return res.status(400).json({ success: false, error: 'Product name is required' });
      data.name = name;
    }
    if (b.sku !== undefined) {
      const sku = cleanText(b.sku || '') || null;
      if (sku && sku.toLowerCase() !== String(existing.sku || '').toLowerCase()) {
        const duplicate = await findDuplicateSku(tenantId, sku, existing.id);
        if (duplicate) {
          return res.status(400).json({ success: false, error: `SKU "${sku}" already exists in your product list` });
        }
      }
      data.sku = sku;
    }
    if (b.barcode !== undefined) data.barcode = cleanText(b.barcode || '') || null;
    if (b.description !== undefined) data.description = cleanText(b.description || '') || null;
    if (b.category !== undefined) data.category = cleanText(b.category || '') || 'General';
    if (b.unit !== undefined) data.unit = cleanText(b.unit || '') || 'pcs';
    if (b.buyingPrice !== undefined) data.buyingPrice = Math.max(0, toNumber(b.buyingPrice ?? 0));
    if (b.sellingPrice !== undefined || b.price !== undefined) {
      const sellingPrice = Math.max(0, toNumber(b.sellingPrice ?? b.price ?? 0));
      data.sellingPrice = sellingPrice;
      data.price = sellingPrice;
    }
    if (b.vatRate !== undefined) data.vatRate = Math.min(100, Math.max(0, toNumber(b.vatRate ?? 0)));
    if (b.stock !== undefined) data.stock = Math.max(0, Math.round(toNumber(b.stock ?? 0)));
    if (b.lowStockAt !== undefined) data.lowStockAt = Math.max(0, Math.round(toNumber(b.lowStockAt ?? 0)));
    if (b.isActive !== undefined) data.isActive = !!b.isActive;
    const stockDelta = data.stock !== undefined ? data.stock - (existing.stock || 0) : 0;
    const product = await prisma.$transaction(async (tx) => {
      const updated = await tx.product.update({ where: { id: existing.id }, data });
      if (stockDelta !== 0) {
        await tx.stockMovement.create({
          data: {
            productId: existing.id,
            type: stockDelta > 0 ? 'ADJUSTMENT_IN' : 'ADJUSTMENT_OUT',
            qty: Math.abs(stockDelta),
            reason: 'Product edit'
          }
        });
      }
      return updated;
    });
    res.json({ success: true, data: product });
  } catch (err) {
    if (err.code === 'P2002') return res.status(400).json({ success: false, error: 'SKU already exists' });
    res.status(400).json({ success: false, error: err.message });
  }
});

router.delete('/products/:id', async (req, res) => {
  try {
    const tenantId = tenantOf(req);
    const existing = await prisma.product.findFirst({ where: { id: req.params.id, tenantId } });
    if (!existing) return res.status(404).json({ success: false, error: 'Product not found' });
    await prisma.product.update({ where: { id: existing.id }, data: { isActive: false } });
    res.json({ success: true });
  } catch (err) { res.status(400).json({ success: false, error: err.message }); }
});

// ─── STOCK ADJUSTMENTS ────────────────────────────────────────────────────────
router.post('/stock/adjust', async (req, res) => {
  try {
    const tenantId = tenantOf(req);
    const { productId, qty, notes } = req.body || {};
    const type = req.body?.type || 'ADJUSTMENT_IN';
    if (!productId || qty === undefined) return res.status(400).json({ success: false, error: 'productId and qty required' });
    if (![...IN_TYPES, ...OUT_TYPES].includes(type)) {
      return res.status(400).json({ success: false, error: 'Invalid stock movement type' });
    }
    const rawQty = Number(qty);
    if (!Number.isFinite(rawQty) || Math.round(rawQty) <= 0) {
      return res.status(400).json({ success: false, error: 'qty must be a positive number' });
    }
    const product = await prisma.product.findFirst({ where: { id: productId, tenantId } });
    if (!product) return res.status(404).json({ success: false, error: 'Product not found' });
    const movementType = type;
    const quantity = Math.round(rawQty);

    const updated = await prisma.$transaction(async (tx) => {
      const current = await tx.product.findFirst({ where: { id: productId, tenantId } });
      if (!current) {
        const err = new Error('Product not found');
        err.status = 404;
        throw err;
      }
      let newStock;
      if (movementType === 'OPENING_STOCK') {
        newStock = quantity;
      } else if (IN_TYPES.includes(movementType)) {
        newStock = (current.stock || 0) + quantity;
      } else {
        newStock = Math.max(0, (current.stock || 0) - quantity);
      }
      const p = await tx.product.update({ where: { id: current.id }, data: { stock: newStock } });
      await tx.stockMovement.create({
        data: { productId: current.id, type: movementType, qty: quantity, reason: notes || movementType }
      });
      return p;
    });

    res.json({ success: true, message: 'Stock adjusted', data: updated, newStock: updated.stock, productName: updated.name });
  } catch (err) { res.status(err.status || 500).json({ success: false, error: err.message }); }
});

// ─── STOCK MOVEMENTS ─────────────────────────────────────────────────────────
router.get('/stock/movements', async (req, res) => {
  try {
    const tenantId = tenantOf(req);
    const { productId, type, page = 1, limit = 50 } = req.query;
    const where = { product: { tenantId } };
    if (productId) where.productId = productId;
    if (type) {
      const allowedTypes = [...IN_TYPES, ...OUT_TYPES, 'ADJUSTMENT'];
      if (!allowedTypes.includes(type)) {
        return res.status(400).json({ success: false, error: 'Invalid stock movement type' });
      }
      where.type = type;
    }
    const take = Math.min(500, Math.max(1, parseInt(limit) || 50));
    const currentPage = Math.max(1, parseInt(page) || 1);
    const [movements, total] = await Promise.all([
      prisma.stockMovement.findMany({
        where,
        include: { product: { select: { name: true, sku: true, unit: true } } },
        orderBy: { createdAt: 'desc' },
        take,
        skip: (currentPage - 1) * take
      }),
      prisma.stockMovement.count({ where })
    ]);
    res.json({ success: true, data: movements, total });
  } catch (err) { res.status(500).json({ success: false, error: err.message }); }
});

// ─── SUPPLIERS ────────────────────────────────────────────────────────────────
router.get('/suppliers', async (req, res) => {
  try {
    const suppliers = await prisma.supplier.findMany({
      where: { tenantId: tenantOf(req) },
      orderBy: { name: 'asc' }
    });
    res.json({ success: true, data: suppliers });
  } catch (err) { res.status(500).json({ success: false, error: err.message }); }
});

router.post('/suppliers', async (req, res) => {
  try {
    const tenantId = tenantOf(req);
    const b = req.body || {};
    const name = cleanText(b.name || '');
    if (!name) return res.status(400).json({ success: false, error: 'Supplier name is required' });
    let code = cleanText(b.code || '') || '';
    if (!code) {
      const existingCodes = await prisma.supplier.findMany({
        where: { tenantId, code: { startsWith: 'SUP-' } },
        select: { code: true }
      });
      const max = existingCodes.reduce((m, s) => {
        const match = /^SUP-(\d+)$/.exec(s.code || '');
        return match ? Math.max(m, parseInt(match[1], 10)) : m;
      }, 0);
      code = 'SUP-' + String(max + 1).padStart(4, '0');
    }
    const supplier = await prisma.supplier.create({
      data: {
        tenantId,
        code,
        name,
        phone: cleanText(b.phone || '') || '',
        email: cleanText(b.email || '') || null,
        address: cleanText(b.address || '') || null,
        kraPin: cleanText(b.kraPin || '') || null,
        contactName: cleanText(b.contactName || '') || null,
        paymentTerms: b.paymentTerms !== undefined && b.paymentTerms !== null && b.paymentTerms !== '' ? String(b.paymentTerms) : null
      }
    });
    res.json({ success: true, data: supplier });
  } catch (err) { res.status(400).json({ success: false, error: err.message }); }
});

router.patch('/suppliers/:id', async (req, res) => {
  try {
    const tenantId = tenantOf(req);
    const existing = await prisma.supplier.findFirst({ where: { id: req.params.id, tenantId } });
    if (!existing) return res.status(404).json({ success: false, error: 'Supplier not found' });
    const b = req.body || {};
    const data = {};
    if (b.name !== undefined) data.name = b.name;
    if (b.phone !== undefined) data.phone = b.phone || '';
    if (b.email !== undefined) data.email = b.email || null;
    if (b.address !== undefined) data.address = b.address || null;
    if (b.kraPin !== undefined) data.kraPin = b.kraPin || null;
    if (b.contactName !== undefined) data.contactName = b.contactName || null;
    if (b.paymentTerms !== undefined) data.paymentTerms = b.paymentTerms === null || b.paymentTerms === '' ? null : String(b.paymentTerms);
    if (b.isActive !== undefined) data.isActive = !!b.isActive;
    const s = await prisma.supplier.update({ where: { id: existing.id }, data });
    res.json({ success: true, data: s });
  } catch (err) { res.status(400).json({ success: false, error: err.message }); }
});

// ─── PURCHASE ORDERS ─────────────────────────────────────────────────────────
router.get('/purchase-orders', async (req, res) => {
  try {
    const tenantId = tenantOf(req);
    const { status, page = 1, limit = 20 } = req.query;
    const where = { tenantId };
    if (status) where.status = status;
    const take = parseInt(limit) || 20;
    const currentPage = parseInt(page) || 1;
    const [orders, total] = await Promise.all([
      prisma.purchaseOrder.findMany({
        where,
        include: {
          supplier: { select: { name: true, phone: true } },
          items: { include: { product: { select: { name: true, sku: true, unit: true } } } }
        },
        orderBy: { createdAt: 'desc' },
        take,
        skip: (currentPage - 1) * take
      }),
      prisma.purchaseOrder.count({ where })
    ]);
    res.json({ success: true, data: orders, total });
  } catch (err) { res.status(500).json({ success: false, error: err.message }); }
});

router.post('/purchase-orders', async (req, res) => {
  try {
    const tenantId = tenantOf(req);
    const { supplierId, items, notes, expectedDate } = req.body;
    if (!supplierId || !Array.isArray(items) || !items.length) {
      return res.status(400).json({ success: false, error: 'Supplier and items required' });
    }
    const supplier = await prisma.supplier.findFirst({ where: { id: supplierId, tenantId } });
    if (!supplier) return res.status(400).json({ success: false, error: 'Supplier not found' });

    const productIds = [...new Set(items.map(i => i.productId).filter(Boolean))];
    const products = await prisma.product.findMany({ where: { id: { in: productIds }, tenantId } });
    const productMap = Object.fromEntries(products.map(p => [p.id, p]));
    for (const item of items) {
      if (!item.productId || !productMap[item.productId]) {
        return res.status(400).json({ success: false, error: `Product not found: ${item.productId || 'unknown'}` });
      }
      const qty = Number(item.qty);
      const unitCost = Number(item.unitCost);
      if (!Number.isFinite(qty) || qty <= 0) {
        return res.status(400).json({ success: false, error: 'Item quantity must be greater than 0' });
      }
      if (!Number.isFinite(unitCost) || unitCost < 0) {
        return res.status(400).json({ success: false, error: 'Item unit cost must be a non-negative number' });
      }
      const taxRate = Number(item.taxRate || 0);
      if (!Number.isFinite(taxRate) || taxRate < 0 || taxRate > 100) {
        return res.status(400).json({ success: false, error: 'Item tax rate must be between 0 and 100' });
      }
    }
    let parsedExpectedDate = null;
    if (expectedDate) {
      parsedExpectedDate = new Date(expectedDate);
      if (Number.isNaN(parsedExpectedDate.getTime())) {
        return res.status(400).json({ success: false, error: 'Invalid expected date' });
      }
    }

    const subtotal = round2(items.reduce((s, i) => s + Number(i.qty) * Number(i.unitCost), 0));
    const taxAmount = round2(items.reduce((s, i) => s + Number(i.qty) * Number(i.unitCost) * (Number(i.taxRate || 0) / 100), 0));
    const total = round2(subtotal + taxAmount);

    const count = await prisma.purchaseOrder.count({ where: { tenantId } });
    let poNumber = 'PO-' + String(count + 1).padStart(5, '0');
    const existing = await prisma.purchaseOrder.findUnique({ where: { tenantId_poNumber: { tenantId, poNumber } } });
    if (existing) poNumber = 'PO-' + Date.now().toString().slice(-8);

    const order = await prisma.purchaseOrder.create({
      data: {
        tenantId,
        supplierId,
        poNumber,
        orderNo: poNumber,
        status: 'DRAFT',
        subtotal,
        taxAmount,
        vatAmount: taxAmount,
        total,
        balance: total,
        amountPaid: 0,
        notes: notes || '',
        expectedDate: parsedExpectedDate,
        orderDate: new Date(),
        items: {
          create: items.map(i => {
            const product = productMap[i.productId];
            return {
              productId: i.productId,
              productName: i.productName || product?.name || '',
              qty: Number(i.qty),
              unitCost: Number(i.unitCost),
              taxRate: Number(i.taxRate || 0),
              subtotal: round2(Number(i.qty) * Number(i.unitCost)),
              receivedQty: 0
            };
          })
        }
      },
      include: {
        supplier: true,
        items: { include: { product: { select: { name: true, sku: true } } } }
      }
    });
    res.json({ success: true, data: order });
  } catch (err) { res.status(500).json({ success: false, error: err.message }); }
});

router.patch('/purchase-orders/:id/receive', async (req, res) => {
  try {
    const tenantId = tenantOf(req);
    const order = await prisma.purchaseOrder.findFirst({
      where: { id: req.params.id, tenantId },
      include: { items: { include: { product: true } } }
    });
    if (!order) return res.status(404).json({ success: false, error: 'Order not found' });
    if (order.status === 'RECEIVED') return res.status(400).json({ success: false, error: 'Already received' });
    if (order.status === 'CANCELLED') return res.status(400).json({ success: false, error: 'Cannot receive a cancelled order' });

    await prisma.$transaction(async (tx) => {
      for (const item of order.items) {
        if (!item.productId) continue;
        const qty = Math.max(0, Math.round(Number(item.qty)));
        if (qty > 0) {
          const updatedProduct = await tx.product.updateMany({
            where: { id: item.productId, tenantId },
            data: { stock: { increment: qty }, buyingPrice: item.unitCost }
          });
          if (updatedProduct.count > 0) {
            await tx.stockMovement.create({
              data: { productId: item.productId, type: 'PURCHASE', qty, reason: 'PO: ' + order.poNumber }
            });
          }
        }
        await tx.purchaseOrderItem.update({
          where: { id: item.id },
          data: { receivedQty: item.qty }
        });
      }
      await tx.purchaseOrder.update({
        where: { id: order.id },
        data: { status: 'RECEIVED', deliveredAt: new Date() }
      });
    });

    res.json({ success: true, message: 'Stock received for ' + order.poNumber });
  } catch (err) { res.status(500).json({ success: false, error: err.message }); }
});

router.patch('/purchase-orders/:id', async (req, res) => {
  try {
    const tenantId = tenantOf(req);
    const existing = await prisma.purchaseOrder.findFirst({ where: { id: req.params.id, tenantId } });
    if (!existing) return res.status(404).json({ success: false, error: 'Order not found' });
    const b = req.body || {};
    const data = {};
    if (b.status !== undefined) {
      const allowedStatuses = ['DRAFT', 'ORDERED', 'CANCELLED'];
      if (b.status === 'RECEIVED') {
        return res.status(400).json({ success: false, error: 'Use the receive endpoint to mark an order received' });
      }
      if (!allowedStatuses.includes(b.status)) {
        return res.status(400).json({ success: false, error: 'Invalid order status' });
      }
      if (existing.status === 'RECEIVED') {
        return res.status(400).json({ success: false, error: 'Received orders cannot be changed' });
      }
      data.status = b.status;
    }
    if (b.notes !== undefined) data.notes = b.notes;
    if (b.expectedDate !== undefined) {
      if (!b.expectedDate) {
        data.expectedDate = null;
      } else {
        const d = new Date(b.expectedDate);
        if (Number.isNaN(d.getTime())) return res.status(400).json({ success: false, error: 'Invalid expected date' });
        data.expectedDate = d;
      }
    }
    if (b.amountPaid !== undefined) {
      const amountPaid = Number(b.amountPaid);
      if (!Number.isFinite(amountPaid) || amountPaid < 0) {
        return res.status(400).json({ success: false, error: 'amountPaid must be a non-negative number' });
      }
      data.amountPaid = amountPaid;
      data.balance = Math.max(0, round2(existing.total - amountPaid));
    }
    const order = await prisma.purchaseOrder.update({ where: { id: existing.id }, data });
    res.json({ success: true, data: order });
  } catch (err) { res.status(400).json({ success: false, error: err.message }); }
});

// ─── STOCK VALUATION ─────────────────────────────────────────────────────────
router.get('/reports/valuation', async (req, res) => {
  try {
    const products = await prisma.product.findMany({
      where: { tenantId: tenantOf(req), isActive: true },
      orderBy: { name: 'asc' }
    });
    const items = products.map(p => ({
      id: p.id, sku: p.sku, name: p.name, category: p.category,
      unit: p.unit, stock: p.stock || 0,
      buyingPrice: p.buyingPrice, sellingPrice: p.sellingPrice,
      costValue: (p.stock || 0) * p.buyingPrice,
      retailValue: (p.stock || 0) * p.sellingPrice,
      potentialProfit: (p.stock || 0) * (p.sellingPrice - p.buyingPrice),
      margin: p.sellingPrice > 0 ? Math.round(((p.sellingPrice - p.buyingPrice) / p.sellingPrice) * 100) : 0
    }));
    const totals = items.reduce((a, i) => ({
      costValue: a.costValue + i.costValue,
      retailValue: a.retailValue + i.retailValue,
      potentialProfit: a.potentialProfit + i.potentialProfit,
      totalUnits: a.totalUnits + i.stock
    }), { costValue: 0, retailValue: 0, potentialProfit: 0, totalUnits: 0 });

    res.json({ success: true, data: { items, totals } });
  } catch (err) { res.status(500).json({ success: false, error: err.message }); }
});

// ─── DASHBOARD STATS ─────────────────────────────────────────────────────────
router.get('/stats', async (req, res) => {
  try {
    const tenantId = tenantOf(req);
    const [products, suppliers, pendingPOs, recentMovements] = await Promise.all([
      prisma.product.findMany({ where: { tenantId, isActive: true }, select: { stock: true, buyingPrice: true, lowStockAt: true, name: true, sku: true } }),
      prisma.supplier.count({ where: { tenantId } }),
      prisma.purchaseOrder.count({ where: { tenantId, status: { in: ['DRAFT', 'ORDERED'] } } }),
      prisma.stockMovement.findMany({
        where: { product: { tenantId } },
        include: { product: { select: { name: true } } },
        orderBy: { createdAt: 'desc' },
        take: 10
      })
    ]);
    const totalProducts = products.length;
    const totalStockValue = products.reduce((s, p) => s + (p.stock || 0) * p.buyingPrice, 0);
    const lowStockItems = products.filter(p => (p.stock || 0) <= (p.lowStockAt || 10));
    const outOfStock = products.filter(p => (p.stock || 0) === 0);

    res.json({ success: true, data: { totalProducts, totalStockValue, lowStockItems, outOfStockCount: outOfStock.length, suppliers, pendingPOs, recentMovements } });
  } catch (err) { res.status(500).json({ success: false, error: err.message }); }
});

module.exports = router;
