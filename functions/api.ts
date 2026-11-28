import { Hono } from 'hono';
import { cors } from 'hono/cors';
import { logger } from 'hono/logger';
import authRouter from './router/auth';
import movieRouter from './router/movie';
import s3Router from './router/s3';
import { handle } from '@hono/netlify';
import {errorResponse} from './middleware/response'


const app = new Hono();

// 全局中间件
app.use('*', logger());
app.use('*', cors());

// 直接挂载，router 内部已有完整路径
app.route('/api/auth', authRouter);
app.route('/api/vod', movieRouter);
app.route('/api/s3', s3Router);

// 未匹配路径统一返回 JSON 404
app.notFound((c) => {
  return c.json(errorResponse('not_found', 404, `路径不存在: ${c.req.method} ${c.req.path}`), 404);
});

// 全局错误兜底
app.onError((err, c) => {
  console.error('[Unhandled Error]', err);
  return c.json(errorResponse('server_error', 500, err.message || '服务器内部错误'), 500);
});

export default handle(app);