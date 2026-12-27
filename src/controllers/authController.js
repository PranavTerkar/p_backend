const authService = require("../services/authService");
const rateLimitService = require("../services/rateLimitService");

const isText = (value) => typeof value === "string" && value.trim() !== "";

const sendError = (res, err) => {
  if (err.retryAfter) res.set("Retry-After", String(err.retryAfter));
  res.status(err.status || 500).json({ message: err.message });
};

const register = async (req, res) => {
  const { name, email, password } = req.body ?? {};
  if (![name, email, password].every(isText)) {
    return res.status(400).json({ message: "name, email and password are required" });
  }

  try {
    await rateLimitService.checkRegister(req.ip);
    const user = await authService.register({ name, email, password });
    res.status(201).json(user);
  } catch (err) {
    sendError(res, err);
  }
};

const login = async (req, res) => {
  const { email, password } = req.body ?? {};
  if (![email, password].every(isText)) {
    return res.status(400).json({ message: "email and password are required" });
  }

  try {
    await rateLimitService.checkLogin({ email, ip: req.ip });
    const result = await authService.login({ email, password });
    await rateLimitService.clearLogin(email);
    res.json(result);
  } catch (err) {
    sendError(res, err);
  }
};

module.exports = { register, login };
