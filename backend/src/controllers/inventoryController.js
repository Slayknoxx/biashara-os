const db = require('../lib/db'); // Adjust based on your DB config

exports.addStock = async (req, res) => {
  const { name, sku, quantity, price } = req.body || {};
  try {
    if (!name) return res.status(400).json({ success: false, error: 'Product name is required' });
    res.status(201).json({ message: `Stock item '${name}' added to BiasharaOS`, status: "success" });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
};
