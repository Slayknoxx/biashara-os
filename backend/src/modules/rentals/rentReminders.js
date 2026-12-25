const { PrismaClient } = require('@prisma/client');
const { sendSMS, templates } = require('../../integrations/africastalking/notifications');
const logger = require('../../config/logger');
const prisma = new PrismaClient();
async function sendRentReminders() {
  try {
    const now = new Date(), month = now.getMonth()+1, year = now.getFullYear();
    const months = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
    const due = `1st ${months[month-1]} ${year}`;
    const leases = await prisma.lease.findMany({ where: { status: 'ACTIVE' }, include: { unit: { include: { property: true } }, payments: { where: { month, year } } } });
    let sent = 0;
    for (const lease of leases) {
      const paid = lease.payments.reduce((s, p) => s + (Number(p.amount) || 0), 0);
      if (paid >= (Number(lease.rentAmount) || 0)) continue;
      try {
        const result = await sendSMS({ tenantId: lease.unit.property.tenantId, to: lease.tenantPhone, message: templates.rentReminder(String(lease.tenantName || 'Tenant').split(' ')[0], `${lease.unit.property.name} - ${lease.unit.unitNo}`, lease.rentAmount, due), module: 'rent' });
        if (result?.success) sent++;
      } catch (leaseErr) {
        logger.error(`Rent reminder failed for lease ${lease.id}:`, leaseErr.message);
      }
    }
    logger.info(`Rent reminders: ${sent} sent`);
  } catch (err) { logger.error('Rent reminder error:', err.message); }
}
module.exports = { sendRentReminders };
