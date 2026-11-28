import { Hono } from 'hono';
import { withDb } from '../db';
import { kv } from '../redis';
import { snakeToCamel, generateCode, createCaptcha, Logger } from '../utils';
import { errorResponse, successResponse } from '../middleware';
import { v4 as uuidv4 } from 'uuid';
import bcrypt from 'bcryptjs';
import crypto from 'crypto';

// ==========================
// 类型定义
// ==========================
interface Variables {
  user: { sub: string };
}

interface RefreshTokenData {
  userId: string;
  revoked: boolean;
}

interface User {
  user_id: string;
  username: string;
  password: string | null;
  nickname: string;
  email: string | null;
  phone: string | null;
  gender: string | null;
  avatar_url: string | null;
  status: string;
  has_password: boolean;
  created_at: Date | null;
  updated_at: Date | null;
  last_login: Date | null;
  email_verified: boolean;
  email_verify_token: string | null;
  email_verify_expires_at: Date | null;
}

interface VerifyCacheItem {
  contactType: 'phone' | 'email';
  contactVal: string;
  code: string;
}

const router = new Hono<{ Variables: Variables }>();

// ==========================
// 环境变量（Netlify Functions 用 process.env）
// ==========================
function getEnv() {
  return {
    RESEND_API_KEY: process.env.RESEND_API_KEY ?? '',
    HOST: process.env.HOST ?? 'localhost',
  };
}

// ==========================
// 格式校验工具
// ==========================
function isValidEmail(email: string): boolean {
  const re = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
  return re.test(email);
}

function isValidPhone(phone: string): boolean {
  const re = /^1[3-9]\d{9}$/;
  return re.test(phone);
}

// ==========================
// 邮件工具
// ==========================
async function sendMail(
  env: { RESEND_API_KEY: string },
  to: string,
  subject: string,
  html: string
) {
  if (!env.RESEND_API_KEY) {
    return { success: false, error: new Error('未配置邮件密钥') };
  }
  try {
    const response = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${env.RESEND_API_KEY}`,
      },
      body: JSON.stringify({
        from: '系统通知 <admin@fred.dpdns.org>',
        to: [to],
        subject: subject,
        html: html,
      }),
    });
    const result = await response.json();
    console.log('Resend 发送结果:', result);
    return { success: response.ok, status: response.status, data: result };
  } catch (err) {
    console.error('Resend 邮件发送失败', err);
    return { success: false, error: err };
  }
}

async function sendActivationEmail(
  env: { RESEND_API_KEY: string; HOST: string },
  targetEmail: string,
  verifyToken: string,
  logger: Logger
) {
  const activeUrl = `https://${env.HOST}/api/auth/email/verify?token=${verifyToken}`;
  const html = `
    <h3>邮箱激活</h3>
    <p>点击链接完成账号激活：<a href="${activeUrl}">${activeUrl}</a></p>
    <p>链接24小时内有效</p>
  `;
  logger.info('发送激活邮件', { targetEmail, activeUrl });
  await kv.set(`activate:${verifyToken}`, targetEmail, 24 * 3600);
  await sendMail(env, targetEmail, '账号邮箱激活', html);
}

async function sendCodeEmail(
  env: { RESEND_API_KEY: string },
  targetEmail: string,
  code: string,
  logger: Logger
) {
  const html = `
    <h3>您的验证码</h3>
    <p>验证码：<b>${code}</b></p>
    <p>5分钟内有效，请勿泄露给他人</p>
  `;
  logger.info('发送邮箱验证码', { targetEmail, code });
  await sendMail(env, targetEmail, '登录/注册验证码', html);
}

// ==========================
// Token 管理（改为接收外部 conn，避免重复连接）
// ==========================
async function createTokens(
  conn: any,
  userId: string,
  logger: Logger
) {
  const accessToken = crypto.randomBytes(32).toString('hex');
  const refreshToken = crypto.randomBytes(40).toString('hex');
  const now = new Date();
  const expiresAt = new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000);

  logger.db('INSERT refresh_tokens', { userId });
  await conn.query(
    'INSERT INTO refresh_tokens (token, user_id, expires_at, created_at, revoked, status) VALUES (?, ?, ?, ?, false, ?)',
    [refreshToken, userId, expiresAt, now, 'active']
  );

  await kv.set(`rt:${refreshToken}`, { userId, revoked: false } satisfies RefreshTokenData, 7 * 86400);
  await kv.set(`at:${accessToken}`, { userId }, 15 * 60);

  const oldRtList = (await kv.get<string[]>(`user:rt:${userId}`)) ?? [];
  oldRtList.push(refreshToken);
  await kv.set(`user:rt:${userId}`, oldRtList, 7 * 86400);

  logger.info('Token生成成功', { userId });
  return { accessToken, refreshToken, expiresIn: 604800 };
}

// ==========================
// 验证码发送 /api/auth/verification
// ==========================
router.post('/verification', async (c) => {
  const logger = new Logger(c.req.raw);
  try {
    const { phone, email } = await c.req.json();
    if (!phone && !email) {
      return c.json(errorResponse('invalid_param', 400, '手机号或邮箱必填'), 400);
    }

    const contactType: 'phone' | 'email' = phone ? 'phone' : 'email';
    const contactVal = phone || email!;
    const code = generateCode();
    const verificationId = uuidv4();

    const limitMinKey = `limit:${contactType}:${contactVal}:min`;
    const limitDayKey = `limit:${contactType}:${contactVal}:day`;
    const failCountKey = `verify_fail:${contactType}:${contactVal}`;

    const minCount = (await kv.get<number>(limitMinKey)) ?? 0;
    const dayCount = (await kv.get<number>(limitDayKey)) ?? 0;
    const failCount = (await kv.get<number>(failCountKey)) ?? 0;

    if (failCount >= 5) {
      return c.json(errorResponse('verify_locked', 429, '验证失败次数过多，请10分钟后重试'), 429);
    }
    if (minCount >= 1) {
      return c.json(errorResponse('tooFrequently', 429, '1分钟内限制发送一次'), 429);
    }
    if (dayCount >= 5) {
      return c.json(errorResponse('dailyLimit', 429, '今日已达发送上限'), 429);
    }

    await kv.set(limitMinKey, minCount + 1, 60);
    await kv.set(limitDayKey, dayCount + 1, 24 * 3600);
    await kv.set(`verify:${verificationId}`, { contactType, contactVal, code } satisfies VerifyCacheItem, 300);

    return c.json(successResponse({ verificationId, expiresIn: 300 }));
  } catch (e) {
    logger.error('发送验证码失败', e);
    return c.json(errorResponse('server_error', 500, (e as Error).message), 500);
  }
});

// ==========================
// 验证码校验 /api/auth/verification/verify
// ==========================
router.post('/verification/verify', async (c) => {
  const logger = new Logger(c.req.raw);
  try {
    const { verificationId, verificationCode } = await c.req.json();
    const cacheData = await kv.get<VerifyCacheItem>(`verify:${verificationId}`);
    if (!cacheData) {
      return c.json(errorResponse('invalid_code', 400, '验证码不存在或已过期'), 400);
    }

    const failKey = `verify_fail:${cacheData.contactType}:${cacheData.contactVal}`;
    if (cacheData.code !== verificationCode) {
      await kv.set(failKey, ((await kv.get<number>(failKey)) ?? 0) + 1, 600);
      return c.json(errorResponse('invalid_code', 400, '验证码错误'), 400);
    }

    await kv.del(failKey);
    const token = crypto.randomBytes(20).toString('hex');
    await kv.set(`valid:${token}`, cacheData, 600);
    await kv.del(`verify:${verificationId}`);
    return c.json(successResponse({ verificationToken: token }));
  } catch (e) {
    logger.error('验证失败', e);
    return c.json(errorResponse('server_error', 500, (e as Error).message), 500);
  }
});

// ==========================
// 注册 /api/auth/signup
// ==========================
router.post('/signup', async (c) => {
  const logger = new Logger(c.req.raw);
  const env = getEnv();
  try {
    const result = await withDb(async (conn) => {
      const { phone, email, verificationToken, username, password, nickname, gender, avatar_url } =
        await c.req.json();

      let validData: VerifyCacheItem | null = null;
      if (!username) {
        if (!verificationToken) {
          return { error: c.json(errorResponse('invalid_param', 400, '验证凭证不能为空'), 400) };
        }
        validData = await kv.get<VerifyCacheItem>(`valid:${verificationToken}`);
        if (!validData) {
          return { error: c.json(errorResponse('invalid_token', 400, '凭证无效或已过期'), 400) };
        }
      }

      let finalUsername = username;
      let finalEmail = email;
      let finalPhone = phone;

      if (validData) {
        if (validData.contactType === 'email') {
          finalEmail = validData.contactVal;
          finalUsername = finalEmail;
        }
        if (validData.contactType === 'phone') {
          finalPhone = validData.contactVal;
          finalUsername = finalPhone;
        }
      }

      if (finalEmail && !isValidEmail(finalEmail)) {
        return { error: c.json(errorResponse('invalid_email', 400, '邮箱格式不正确'), 400) };
      }
      if (finalPhone && !isValidPhone(finalPhone)) {
        return { error: c.json(errorResponse('invalid_phone', 400, '手机号格式不正确'), 400) };
      }
      if (!finalUsername) {
        return { error: c.json(errorResponse('invalid_param', 400, '用户名不能为空'), 400) };
      }

      const [existUser] = await conn.query('SELECT 1 FROM users WHERE username = ?', [finalUsername]);
      if ((existUser as any[]).length > 0) {
        return { error: c.json(errorResponse('exists', 409, '用户名已被注册'), 409) };
      }

      if (finalEmail) {
        const [e] = await conn.query('SELECT 1 FROM users WHERE email = ?', [finalEmail]);
        if ((e as any[]).length) return { error: c.json(errorResponse('exists', 409, '邮箱已注册'), 409) };
      }

      if (finalPhone) {
        const [p] = await conn.query('SELECT 1 FROM users WHERE phone = ?', [finalPhone]);
        if ((p as any[]).length) return { error: c.json(errorResponse('exists', 409, '手机号已注册'), 409) };
      }

      const userId = uuidv4();
      const pwd = password ? bcrypt.hashSync(password, 10) : null;

      let emailToken: string | null = null;
      if (finalEmail) {
        emailToken = crypto.randomBytes(32).toString('hex');
        await sendActivationEmail(env, finalEmail, emailToken, logger);
      }

      await conn.query(
        `INSERT INTO users (
          user_id, username, password, nickname,
          email, phone, gender, avatar_url,
          has_password, email_verified,
          email_verify_token, email_verify_expires_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          userId,
          finalUsername,
          pwd,
          nickname || '',
          finalEmail || null,
          finalPhone || null,
          gender || null,
          avatar_url || null,
          !!pwd,
          !finalEmail,
          emailToken,
          emailToken ? new Date(Date.now() + 86400000) : null,
        ]
      );

      if (verificationToken) await kv.del(`valid:${verificationToken}`);

      return { message: finalEmail ? '注册成功，已发送激活邮件' : '注册成功，请登录' };
    });

    if ('error' in result) return result.error;
    return c.json(successResponse({ message: result.message }));
  } catch (e) {
    logger.error('注册失败', e);
    return c.json(errorResponse('signup_fail', 500, (e as Error).message), 500);
  }
});

// ==========================
// 登录 /api/auth/login
// ==========================
router.post('/login', async (c) => {
  const logger = new Logger(c.req.raw);
  try {
    const result = await withDb(async (conn) => {
      const { username, password, verificationToken } = await c.req.json();
      let user: User | null = null;

      if (verificationToken) {
        const valid = await kv.get<VerifyCacheItem>(`valid:${verificationToken}`);
        if (!valid) return { error: c.json(errorResponse('invalid_token', 400, '凭证无效'), 400) };
        const colMap: Record<string, string> = { phone: 'phone', email: 'email' };
        const col = colMap[valid.contactType];
        const [rows] = await conn.query(`SELECT * FROM users WHERE ${col} = ?`, [valid.contactVal]);
        user = (rows as User[])[0] ?? null;
      } else {
        const [rows] = await conn.query('SELECT * FROM users WHERE username = ?', [username]);
        const u = (rows as User[])[0];
        if (!u || !password || !u.password || !bcrypt.compareSync(password, u.password)) {
          return { error: c.json(errorResponse('auth_fail', 400, '账号或密码错误'), 400) };
        }
        user = u;
      }

      if (!user) return { error: c.json(errorResponse('not_found', 404, '用户不存在'), 404) };
      if (user.email && !user.email_verified) {
        return { error: c.json(errorResponse('email_not_verify', 403, '请先激活邮箱'), 403) };
      }

      await conn.query('UPDATE users SET last_login = NOW() WHERE user_id = ?', [user.user_id]);
      await kv.set(`user:info:${user.user_id}`, user, 600);
      const tokens = await createTokens(conn, user.user_id, logger);
      return { tokens };
    });

    if ('error' in result) return result.error;
    return c.json(successResponse(snakeToCamel({ tokenType: 'Bearer', ...result.tokens })));
  } catch (e) {
    logger.error('登录失败', e);
    return c.json(errorResponse('login_fail', 500, (e as Error).message), 500);
  }
});

// ==========================
// 刷新Token /api/auth/token
// ==========================
router.post('/token', async (c) => {
  const logger = new Logger(c.req.raw);
  try {
    const result = await withDb(async (conn) => {
      const { grantType, refreshToken } = await c.req.json();
      if (grantType !== 'refresh_token') {
        return { error: c.json(errorResponse('unsupported', 400, '仅支持 refresh_token'), 400) };
      }

      const rtData = await kv.get<RefreshTokenData>(`rt:${refreshToken}`);
      if (!rtData || rtData.revoked) {
        return { error: c.json(errorResponse('invalid_rt', 401, '登录已过期，请重新登录'), 401) };
      }

      await kv.set(`rt:${refreshToken}`, { ...rtData, revoked: true } satisfies RefreshTokenData, 10);
      await conn.query('UPDATE refresh_tokens SET revoked = true WHERE token = ?', [refreshToken]);
      const tokens = await createTokens(conn, rtData.userId, logger);
      return { tokens };
    });

    if ('error' in result) return result.error;
    return c.json(successResponse(snakeToCamel({ tokenType: 'Bearer', ...result.tokens })));
  } catch (e) {
    logger.error('刷新token失败', e);
    return c.json(errorResponse('token_fail', 500, (e as Error).message), 500);
  }
});

// ==========================
// 获取用户信息 /api/auth/user/info
// ==========================
router.get('/user/info', async (c) => {
  const logger = new Logger(c.req.raw);
  const userId = c.get('user')?.sub as string;
  try {
    const user = await withDb(async (conn) => {
      let u = await kv.get<User>(`user:info:${userId}`);
      if (!u) {
        const [rows] = await conn.query('SELECT * FROM users WHERE user_id = ?', [userId]);
        u = (rows as User[])[0];
        if (u) await kv.set(`user:info:${userId}`, u, 600);
      }
      return u;
    });

    if (!user) return c.json(errorResponse('not_found', 404, '用户不存在'), 404);

    const resData = snakeToCamel({
      userId: user.user_id,
      username: user.username,
      nickname: user.nickname,
      email: user.email,
      phone: user.phone,
      gender: user.gender,
      avatarUrl: user.avatar_url,
      hasPassword: user.has_password,
      emailVerified: user.email_verified,
    });
    return c.json(successResponse(resData));
  } catch (e) {
    logger.error('获取信息失败', e);
    return c.json(errorResponse('error', 500, (e as Error).message), 500);
  }
});

// ==========================
// 修改用户资料 /api/auth/user/update
// ==========================
router.post('/user/update', async (c) => {
  const logger = new Logger(c.req.raw);
  const userId = c.get('user')?.sub as string;
  try {
    const result = await withDb(async (conn) => {
      const { username, nickname, email, phone, avatar_url, gender } = await c.req.json();
      const updateFields: string[] = [];
      const updateParams: any[] = [];
      if (username !== undefined) { updateFields.push('username = ?'); updateParams.push(username); }
      if (nickname !== undefined) { updateFields.push('nickname = ?'); updateParams.push(nickname); }
      if (email !== undefined) { updateFields.push('email = ?'); updateParams.push(email); }
      if (phone !== undefined) { updateFields.push('phone = ?'); updateParams.push(phone); }
      if (avatar_url !== undefined) { updateFields.push('avatar_url = ?'); updateParams.push(avatar_url); }
      if (gender !== undefined) { updateFields.push('gender = ?'); updateParams.push(gender); }

      if (updateFields.length === 0) {
        return { error: c.json(errorResponse('empty_update', 400, '无更新字段'), 400) };
      }
      updateFields.push('updated_at = NOW()');
      updateParams.push(userId);

      await conn.query(`UPDATE users SET ${updateFields.join(', ')} WHERE user_id = ?`, updateParams);
      await kv.del(`user:info:${userId}`);
      return { ok: true };
    });

    if ('error' in result) return result.error;
    return c.json(successResponse(null));
  } catch (e) {
    logger.error('更新失败', e);
    return c.json(errorResponse('update_fail', 500, (e as Error).message), 500);
  }
});

// ==========================
// 登出 /api/auth/logout
// ==========================
router.post('/logout', async (c) => {
  const logger = new Logger(c.req.raw);
  const userId = c.get('user')?.sub as string;
  try {
    await withDb(async (conn) => {
      const rtList = (await kv.get<string[]>(`user:rt:${userId}`)) ?? [];
      for (const rt of rtList) {
        await kv.set(`rt:${rt}`, { userId, revoked: true } satisfies RefreshTokenData, 10);
      }
      await kv.del(`user:rt:${userId}`);
      await kv.del(`user:info:${userId}`);
      await conn.query('UPDATE refresh_tokens SET revoked = true WHERE user_id = ?', [userId]);
    });

    return c.json(successResponse({ message: '登出成功' }));
  } catch (e) {
    logger.error('登出失败', e);
    return c.json(errorResponse('logout_fail', 500, (e as Error).message), 500);
  }
});

// ==========================
// 图形验证码 /api/auth/captcha
// ==========================
router.get('/captcha', async (c) => {
  try {
    const cap = createCaptcha();
    const captchaText = cap.text.toLowerCase();
    const id = uuidv4();
    await kv.set(`captcha:${id}`, captchaText, 180);
    return c.body(cap.data, 200, {
      'X-Captcha-Id': id,
      'Content-Type': 'image/svg+xml',
    });
  } catch (e) {
    const logger = new Logger(c.req.raw);
    logger.error('生成图形验证码失败', e);
    return c.json(errorResponse('captcha_err', 500, '验证码生成失败'), 500);
  }
});

// ==========================
// 独立图形验证码校验接口 /api/auth/captcha/verify
// ==========================
router.post('/captcha/verify', async (c) => {
  const logger = new Logger(c.req.raw);
  try {
    const { captchaId, captcha } = await c.req.json();
    if (!captchaId || !captcha) {
      return c.json(errorResponse('invalid_param', 400, '验证码ID和验证码不能为空'), 400);
    }
    const cacheKey = `captcha:${captchaId}`;
    const realCode = await kv.get<string>(cacheKey);
    if (!realCode) {
      return c.json(errorResponse('captcha_expire', 400, '验证码已过期，请刷新'), 400);
    }
    if (realCode !== captcha.toLowerCase()) {
      return c.json(errorResponse('captcha_err', 400, '验证码错误'), 400);
    }
    await kv.del(cacheKey);
    return c.json(successResponse('验证码验证通过'));
  } catch (e) {
    logger.error('图形验证码校验失败', e);
    return c.json(errorResponse('server_error', 500, (e as Error).message), 500);
  }
});

// ==========================
// 发送邮箱验证码 /api/auth/email/send
// ==========================
router.post('/email/send', async (c) => {
  const logger = new Logger(c.req.raw);
  const env = getEnv();
  try {
    const { email, captchaId, captcha } = await c.req.json();
    const realCode = await kv.get<string>(`captcha:${captchaId}`);
    if (!realCode || realCode !== captcha.toLowerCase()) {
      return c.json(errorResponse('captcha_err', 400, '图形验证码错误'), 400);
    }
    await kv.del(`captcha:${captchaId}`);
    const code = generateCode();
    const vid = uuidv4();
    await kv.set(
      `email:${vid}`,
      { contactType: 'email', contactVal: email, code } satisfies VerifyCacheItem,
      300
    );
    await sendCodeEmail(env, email, code, logger);
    return c.json(successResponse({ verificationId: vid }));
  } catch (e) {
    logger.error('发送邮箱验证码失败', e);
    return c.json(errorResponse('send_fail', 500, (e as Error).message), 500);
  }
});

// ==========================
// 邮箱验证码校验 /api/auth/email/verify (POST)
// ==========================
router.post('/email/verify', async (c) => {
  const logger = new Logger(c.req.raw);
  try {
    const { verificationId, verificationCode } = await c.req.json();
    const data = await kv.get<VerifyCacheItem>(`email:${verificationId}`);
    if (!data || data.code !== verificationCode) {
      return c.json(errorResponse('code_err', 400, '验证码错误'), 400);
    }
    const token = crypto.randomBytes(20).toString('hex');
    await kv.set(`valid:${token}`, data, 600);
    await kv.del(`email:${verificationId}`);
    return c.json(successResponse({ verificationToken: token }));
  } catch (e) {
    logger.error('邮箱验证失败', e);
    return c.json(errorResponse('verify_err', 500, (e as Error).message), 500);
  }
});

// ==========================
// 邮箱激活链接访问 /api/auth/email/verify (GET)
// ==========================
router.get('/email/verify', async (c) => {
  const logger = new Logger(c.req.raw);
  try {
    const result = await withDb(async (conn) => {
      const token = c.req.query('token');
      const email = await kv.get<string>(`activate:${token}`);
      if (!email) {
        return { error: c.json(errorResponse('expired', 400, '激活链接已过期或无效'), 400) };
      }

      await conn.query(
        `UPDATE users 
         SET email_verified = true, email_verify_token = null, email_verify_expires_at = null, updated_at = NOW() 
         WHERE email = ?`,
        [email]
      );
      await kv.del(`activate:${token}`);
      return { ok: true };
    });

    if ('error' in result) return result.error;
    return c.json(successResponse({ message: '邮箱激活成功' }));
  } catch (e) {
    logger.error('激活失败', e);
    return c.json(errorResponse('active_fail', 500, (e as Error).message), 500);
  }
});

export default router;