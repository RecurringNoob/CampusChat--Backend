/**
 * src/auth/services/otp.service.js
 *
 *  - OTP hashed at rest (bcrypt), single-use, only the newest code is valid.
 *  - Brute-force protection: attempts are counted with an atomic $inc and the code is
 *    burned after MAX_ATTEMPTS, no matter how many requests/IPs are used in parallel.
 */

import { Otp as OtpModel }  from "../models/otp.model.js";
import { generateOtp }      from "../utils/otp.util.js";
import { sendOtpEmail as defaultSend } from "../config/mailer.js";
import { authConfig }       from "../config/auth.config.js";
import bcrypt               from "bcrypt";

const OTP_HASH_ROUNDS = 10;
export const MAX_OTP_ATTEMPTS = 5;

const err = (msg, code) => Object.assign(new Error(msg), { code });

export function createOtpService({
  Otp = OtpModel,
  sendEmail = defaultSend,
  expiresInMinutes = authConfig.otp.expiresInMinutes,
  hashRounds = OTP_HASH_ROUNDS,
  now = () => Date.now(),
} = {}) {
  const sendOtp = async (email) => {
    const code = generateOtp();
    const codeHash = await bcrypt.hash(code, hashRounds);
    const expiresAt = new Date(now() + expiresInMinutes * 60_000);

    await Otp.deleteMany({ email });                                   // invalidate previous OTPs
    await Otp.create({ email, code: codeHash, attempts: 0, expiresAt });
    await sendEmail({ to: email, code, expiresInMinutes });
  };

  const verifyOtp = async (email, code) => {
    // Count the attempt BEFORE checking the code, atomically.
    const record = await Otp.findOneAndUpdate({ email }, { $inc: { attempts: 1 } }, { new: true });

    if (!record) throw err("OTP not found", "OTP_NOT_FOUND");
    if (record.expiresAt < new Date(now())) throw err("OTP expired", "OTP_EXPIRED");
    if (record.attempts > MAX_OTP_ATTEMPTS) {
      await Otp.deleteOne({ _id: record._id });
      throw err("Too many attempts — request a new code", "OTP_LOCKED");
    }

    const valid = await bcrypt.compare(String(code), record.code);
    if (!valid) throw err("OTP is invalid", "OTP_INVALID");

    await Otp.deleteOne({ _id: record._id }); // one-time use
  };

  return { sendOtp, verifyOtp };
}

const defaultService = createOtpService();
export const { sendOtp, verifyOtp } = defaultService;
