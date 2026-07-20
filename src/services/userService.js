const User = require("../models/userSchema");

const getUsers = async () => {
  return await User.findAll();
};

module.exports = { getUsers };
