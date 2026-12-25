const express = require('express');
const { PrismaClient } = require('@prisma/client');

const router = express.Router();
const prisma = new PrismaClient();

const tenantOf = (req) => req.tenantId || req.tenant?.id;

// POS cashiers are limited to browsing products and recording sales.
router.use((req, res, next) => {
  if (req.user?.role !== 'CASHIER') return next();
  const allowed =
    (req.method === 'GET' && req.path === '/products') ||
    (req.method === 'POST' && req.path === '/sales');
  if (!allowed) {
    return res.status(403).json({ success: false, error: 'POS users can only view products and make sales' });
  }
  next();
});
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
    const name = cleanText(b.name || '');
    if (!name) return res.status(400).json({ success: false, error: 'Product name is required' });
    const sku = cleanText(b.sku || '') || null;
    const duplicate = await findDuplicateSku(tenantId, sku);
    if (duplicate) {
      return res.status(400).json({ success: false, error: `SKU "${sku}" already exists in your product list` });
    }
    const sellingPrice = Math.max(0, toNumber(b.sellingPrice ?? b.price ?? 0));
    const stock = Math.max(0, Math.round(toNumber(b.stock ?? b.openingStock ?? 0)));
    const product = await prisma.$transaction(async (tx) => {
      const created = await tx.product.create({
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
          stock,
          lowStockAt: Math.max(0, Math.round(toNumber(b.lowStockAt ?? 10))),
          isActive: true
        }
      });
      if (stock > 0) {
        await tx.stockMovement.create({
          data: { productId: created.id, type: 'OPENING_STOCK', qty: stock, reason: 'Opening stock' }
        });
      }
      return created;
    });
    res.status(201).json({ success: true, data: product });
  } catch (err) {
    if (err.code === 'P2002') return res.status(400).json({ success: false, error: 'SKU already exists' });
    res.status(400).json({ success: false, error: err.message });
  }
});

// PATCH /api/retail/products/:id - update product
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
    if (type && ![...IN_TYPES, ...OUT_TYPES].includes(type)) {
      return res.status(400).json({ success: false, error: 'Invalid stock movement type' });
    }
    const movementType = type || 'ADJUSTMENT_IN';
    const rawQty = Number(qty);
    if (!Number.isFinite(rawQty) || Math.round(rawQty) <= 0) {
      return res.status(400).json({ success: false, error: 'qty must be a positive number' });
    }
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
      await tx.stockMovement.create({ data: { productId: current.id, type: movementType, qty: quantity, reason: notes || movementType } });
      return p;
    });

    res.json({ success: true, data: updated, newStock: updated.stock });
  } catch (err) {
    res.status(err.status || 500).json({ success: false, error: err.message });
  }
});

// POST /api/retail/sales
router.post('/sales', async (req, res) => {
  const tenantId = tenantOf(req);
  const body = req.body || {};
  const items = body.items;
  if (!Array.isArray(items) || items.length === 0) {
    return res.status(400).json({ success: false, error: 'No items in cart' });
  }
  const paymentMethod = String(body.paymentMethod || 'CASH').toUpperCase();
  const allowedMethods = ['CASH', 'MPESA', 'CARD', 'CREDIT', 'BANK_TRANSFER'];
  if (!allowedMethods.includes(paymentMethod)) {
    return res.status(400).json({ success: false, error: 'Invalid payment method' });
  }

  try {
    const productIds = [...new Set(items.map(i => i.productId).filter(Boolean))];
    const products = await prisma.product.findMany({ where: { id: { in: productIds }, tenantId, isActive: true } });
    const productMap = Object.fromEntries(products.map(p => [p.id, p]));
    for (const item of items) {
      if (!item.productId || !productMap[item.productId]) {
        return res.status(400).json({ success: false, error: `Product not found: ${item.productId || 'unknown'}` });
      }
    }

    let customer = null;
    if (body.customerId) {
      customer = await prisma.customer.findFirst({ where: { id: body.customerId, tenantId } });
      if (!customer) return res.status(400).json({ success: false, error: 'Customer not found' });
    }
    if (paymentMethod === 'CREDIT' && !customer) {
      return res.status(400).json({ success: false, error: 'Select a customer for credit sales' });
    }

    const preparedItems = items.map((item) => {
      const product = productMap[item.productId];
      const rawQty = Number(item.qty ?? item.quantity ?? 1);
      if (!Number.isFinite(rawQty) || rawQty <= 0) {
        const err = new Error(`Invalid quantity for ${product.name}`);
        err.status = 400;
        throw err;
      }
      const qty = Math.max(1, Math.round(rawQty));
      const productPrice = Number(product.sellingPrice ?? product.price ?? 0);
      // Cashiers cannot override the shelf price; they may still apply discounts.
      let unitPrice;
      if (req.user?.role === 'CASHIER') {
        unitPrice = productPrice;
      } else {
        const requestedPrice = Number(item.unitPrice ?? item.price ?? productPrice);
        if (!Number.isFinite(requestedPrice) || requestedPrice < 0) {
          const err = new Error(`Invalid price for ${product.name}`);
          err.status = 400;
          throw err;
        }
        unitPrice = requestedPrice;
      }
      if (!Number.isFinite(unitPrice) || unitPrice < 0) unitPrice = 0;
      const rawDiscount = Number(item.discount ?? 0);
      const discount = Number.isFinite(rawDiscount) ? Math.min(100, Math.max(0, rawDiscount)) : 0;
      const rawVat = Number(item.vatRate ?? product.vatRate ?? 16);
      const vatRate = Number.isFinite(rawVat) ? Math.min(100, Math.max(0, rawVat)) : 0;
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
    const rawGlobalDiscount = Number(body.discount || 0);
    const globalDiscount = round2(
      Math.min(Number.isFinite(rawGlobalDiscount) ? Math.max(0, rawGlobalDiscount) : 0, subtotal)
    );
    const total = round2(Math.max(0, subtotal - globalDiscount));
    if (paymentMethod === 'CREDIT' && customer && customer.creditLimit > 0 &&
        customer.creditBalance + total > customer.creditLimit) {
      return res.status(400).json({
        success: false,
        error: `Credit limit exceeded. Available: KES ${Math.max(0, customer.creditLimit - customer.creditBalance).toLocaleString()}`
      });
    }
    // VAT is included in prices, so a global discount reduces the VAT proportionally.
    const vatAmount = round2(
      preparedItems.reduce((s, i) => s + i.vatAmount, 0) * (subtotal > 0 ? total / subtotal : 0)
    );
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
          cashierId: req.user?.id || null,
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
        const stockUpdate = await tx.product.updateMany({
          where: { id: item.productId, tenantId, isActive: true, stock: { gte: item.qty } },
          data: { stock: { decrement: item.qty } }
        });
        if (stockUpdate.count === 0) {
          const err = new Error(`Insufficient stock for ${item.productName}`);
          err.status = 400;
          throw err;
        }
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
      include: {
        items: { include: { product: true } },
        cashier: { select: { id: true, name: true } }
      }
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
    if (sale.status !== 'COMPLETED') {
      return res.status(400).json({ success: false, error: sale.status === 'REFUNDED' ? 'Already refunded' : 'Only completed sales can be refunded' });
    }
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
      if (sale.customerId) {
        const customer = await tx.customer.findFirst({ where: { id: sale.customerId, tenantId } });
        if (customer) {
          const credit = await tx.creditSale.findFirst({ where: { saleId: sale.id, tenantId } });
          const creditReversal = credit && credit.status !== 'PAID' ? Math.max(0, credit.balance) : 0;
          if (credit && credit.status !== 'PAID') {
            await tx.creditSale.update({
              where: { id: credit.id },
              data: { balance: 0, status: 'WRITTEN_OFF', notes: `${credit.notes || ''} (Refunded ${sale.receiptNo || sale.id})`.trim() }
            });
          }
          await tx.customer.update({
            where: { id: customer.id },
            data: {
              totalPurchases: Math.max(0, (customer.totalPurchases || 0) - (sale.total || 0)),
              totalRevenue: Math.max(0, (customer.totalRevenue || 0) - (sale.total || 0)),
              creditBalance: Math.max(0, (customer.creditBalance || 0) - creditReversal)
            }
          });
        }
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
      if (from) {
        const fromDate = new Date(from);
        if (Number.isNaN(fromDate.getTime())) return res.status(400).json({ success: false, error: 'Invalid from date' });
        where.createdAt.gte = fromDate;
      }
      if (to) {
        const toDate = /^\d{4}-\d{2}-\d{2}$/.test(String(to)) ? new Date(`${to}T23:59:59.999`) : new Date(to);
        if (Number.isNaN(toDate.getTime())) return res.status(400).json({ success: false, error: 'Invalid to date' });
        where.createdAt.lte = toDate;
      }
    }
    if (method) where.paymentMethod = String(method).toUpperCase();
    const take = parseInt(limit) || 20;
    const currentPage = parseInt(page) || 1;
    const [sales, total] = await Promise.all([
      prisma.sale.findMany({
        where,
        include: {
          items: { include: { product: true } },
          customer: { select: { id: true, name: true, phone: true } },
          cashier: { select: { id: true, name: true } }
        },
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
