import { Context, Next } from 'hono';
import { errorResponse } from '../middleware';
import { kv } from '../redis';
import { Logger } from '../utils';

export async function authMiddleware(c: Context, next: Next) {
  const logger = new Logger(c.req.raw);
  logger.info('【鉴权中间件】开始校验登录状态');

  try {
    const authHeader = c.req.header('authorization');
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      logger.warn('【鉴权失败】未提供 Token');
      return c.json(errorResponse('unauthorized', 401, '请先登录'), 401);
    }

    const token = authHeader.split(' ')[1];

    // ✅ 用 accessToken 查，不是 rt:
    const redisKey = `at:${token}`;
    logger.redis('GET', redisKey);

    const userData = await kv.get<{ userId: string }>(redisKey);
    if (!userData) {
      logger.warn('【鉴权失败】AccessToken 无效或已过期', { token: token.slice(0, 10) });
      return c.json(errorResponse('invalid_token', 401, '登录已过期，请重新登录'), 401);
    }

    // ✅ 正确挂载用户信息
    c.set('user', { sub: userData.userId });
    logger.info('【鉴权成功】用户ID：' + userData.userId);

    await next();
  } catch (err) {
    logger.error('【鉴权异常】', err);
    return c.json(errorResponse('auth_error', 401, '登录状态校验失败'), 401);
  }
}