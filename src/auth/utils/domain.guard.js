import { authConfig } from "../config/auth.config.js";

export const isAllowedDomain = (email) => {
  if (typeof email !== "string" || !email) return false;
  if (authConfig.demoMode) return true; // explicit DEMO_MODE=true only
  const domain = email.split("@")[1]?.toLowerCase();
  return domain ? authConfig.allowedEmailDomains.includes(domain) : false;
};
