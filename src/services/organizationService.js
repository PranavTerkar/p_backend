const organizationSchema = require("../models/organizationSchema");

const createOrganization = async ({ name, ownerUserId }) => {
  if (!name || !name.trim()) {
    const err = new Error("name is required");
    err.status = 400;
    throw err;
  }

  return organizationSchema.createWithOwner({ name: name.trim(), ownerUserId });
};

const listOrganizations = (userId) => organizationSchema.listForUser(userId);

module.exports = { createOrganization, listOrganizations };
