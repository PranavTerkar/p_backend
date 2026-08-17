const organizationService = require("../services/organizationService");

const createOrganization = async (req, res) => {
  try {
    const organization = await organizationService.createOrganization({
      name: req.body.name,
      ownerUserId: req.user.id,
    });
    res.status(201).json(organization);
  } catch (err) {
    res.status(err.status || 500).json({ message: err.message });
  }
};

module.exports = { createOrganization };
