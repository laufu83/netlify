import { Hono } from 'hono';
import { cors } from 'hono/cors';
import { logger } from 'hono/logger';
import authRouter from './router/auth';
import movieRouter from './router/movie';
import s3Router from './router/s3';
import { handle } from '@hono/netlify';
import { errorResponse } from './utils'


const app = new Hono();

// 全局中间件
app.use('*', logger());
app.use('*', cors());


// 直接挂载，router 内部已有完整路径
app.route('/api/auth', authRouter);
app.route('/api/vod', movieRouter);
app.route('/api/s3', s3Router);
// ===== 默认接口 =====
app.get('/', (c) => {
  return c.json({
    name: 'VOD API',
    version: '1.0.0',
    status: 'ok',
    endpoints: {
      auth: '/api/auth',
      vod: '/api/vod',
      s3: '/api/s3',
      health: '/health'
    }
  });
});

// ===== 健康检查 =====
// 轻量级探活：不访问数据库/外部依赖，适合 LB、K8s、Netlify 健康探测
app.get('/health', (c) => {
  return c.json({
    status: 'ok',
    timestamp: new Date().toISOString(),
    uptime: Math.floor(process.uptime()),
    env: process.env.NODE_ENV || 'development'
  });
});
// 未匹配路径统一返回 JSON 404
app.notFound((c) => {
    return errorResponse(404, `路径不存在: ${c.req.method} ${c.req.path}`);
});

// 全局错误兜底
app.onError((err, c) => {
    console.error('[Unhandled Error]', err);
    return errorResponse(500, err.message || '服务器内部错误');
});

export default handle(app);