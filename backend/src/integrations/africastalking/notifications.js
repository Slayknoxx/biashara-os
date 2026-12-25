const AfricasTalking = require('africastalking');
const axios = require('axios');
const { PrismaClient } = require('@prisma/client');
const logger = require('../../config/logger');
const prisma = new PrismaClient();
const at = process.env.AT_API_KEY && process.env.AT_USERNAME
  ? AfricasTalking({ apiKey: process.env.AT_API_KEY, username: process.env.AT_USERNAME })
  : null;
const smsService = at?.SMS;

async function sendSMS({ tenantId, to, message, module: mod = 'general' }) {
  if (!smsService) return { success: false, error: 'SMS not configured' };
  try {
    const rawPhones = (Array.isArray(to) ? to : [to]).map(p => String(p || '').trim()).filter(Boolean);
    if (!rawPhones.length) return { success: false, error: 'No phone number provided' };
    const normalized = rawPhones.map(p => p.replace(/\s+/g, '').replace(/^0/, '+254').replace(/^\+254/, '+254').replace(/^254/, '+254'));
    const res = await smsService.send({ to: normalized, message, from: process.env.AT_SENDER_ID || 'BiasharaOS' });
    const recipient = res?.SMSMessageData?.Recipients?.[0];
    if (tenantId) {
      await prisma.smsLog.create({ data: { tenantId, to: normalized.join(','), message, module: mod, status: recipient?.status || 'queued', messageId: recipient?.messageId, cost: recipient?.cost } }).catch(() => {});
    }
    const status = String(recipient?.status || '');
    logger.info(`SMS to ${normalized}: ${status}`);
    const failedStatus = /fail|error|invalid|reject|blacklist|insufficient/i.test(status);
    return failedStatus ? { success: false, error: status } : { success: true };
  } catch (err) {
    logger.error('SMS error:', err.message);
    return { success: false, error: err.message };
  }
}

async function sendWhatsApp({ to, bodyText }) {
  try {
    if (!process.env.WA_ACCESS_TOKEN || process.env.WA_ACCESS_TOKEN === 'your_access_token') return { success: false };
    const phone = to.replace(/^0/, '254').replace(/^\+/, '');
    await axios.post(`https://graph.facebook.com/v18.0/${process.env.WA_PHONE_NUMBER_ID}/messages`,
      { messaging_product: 'whatsapp', to: phone, type: 'text', text: { body: bodyText } },
      { headers: { Authorization: `Bearer ${process.env.WA_ACCESS_TOKEN}` } });
    return { success: true };
  } catch (err) {
    logger.error('WhatsApp error:', err.response?.data || err.message);
    return { success: false };
  }
}

const templates = {
  payslip: (name, net, month, year, ref) => `Dear ${name}, your salary for ${month}/${year} of KES ${Number(net).toLocaleString()} has been processed. Ref: ${ref}. BiasharaOS`,
  rentReminder: (name, unit, amount, due) => `Dear ${name}, rent for ${unit} of KES ${Number(amount).toLocaleString()} is due on ${due}. Pay via M-Pesa: ${process.env.MPESA_SHORTCODE}. BiasharaOS`,
  rentReceipt: (name, amount, month, ref) => `Dear ${name}, rent of KES ${Number(amount).toLocaleString()} for ${month} received. Ref: ${ref}. Thank you! BiasharaOS`,
  saleReceipt: (name, total, receiptNo, items) => `Thank you ${name}! Receipt: ${receiptNo}. Total: KES ${Number(total).toLocaleString()} (${items} item(s)). BiasharaOS`,
  invoiceDue: (client, invoiceNo, amount, due) => `Dear ${client}, Invoice ${invoiceNo} for KES ${Number(amount).toLocaleString()} is due on ${due}. BiasharaOS`
};

module.exports = { sendSMS, sendWhatsApp, templates };
