import { Hono } from 'hono';
import { errorResponse, successResponse } from '../utils';

// ==========================
// 类型定义
// ==========================
interface Variables {
  user: { sub: string };
}

const router = new Hono<{ Variables: Variables }>();
const bucketName = 'movies';

// 提取 Content-Type
function getContentType(filename: string): string {
  const ext = filename.split('.').pop()?.toLowerCase() || '';
  const map: Record<string, string> = {
    txt: 'text/plain; charset=utf-8',
    json: 'application/json; charset=utf-8',
    js: 'application/javascript; charset=utf-8',
    html: 'text/html; charset=utf-8',
    css: 'text/css; charset=utf-8',
    png: 'image/png',
    jpg: 'image/jpeg',
    jpeg: 'image/jpeg',
    gif: 'image/gif',
    webp: 'image/webp',
    svg: 'image/svg+xml',
    pdf: 'application/pdf',
    zip: 'application/zip',
  };
  return map[ext] || 'application/octet-stream';
}

// 全局鉴权：所有文件接口需要登录
// router.use('*', authMiddleware);

// ==========================
// 1. 文件上传
// ==========================
router.post('/upload', async (c) => {
  try {
    const SUPABASE_URL = process.env.SUPABASE_URL;
    const SUPABASE_SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY;
    if (!SUPABASE_URL || !SUPABASE_SERVICE_ROLE_KEY) {
      return errorResponse(500, '缺失 Supabase 环境变量');
    }

    const filenameFromQuery = c.req.query('filename');
    const contentType = c.req.header('content-type') || '';
    const isFormData = contentType.includes('multipart/form-data');

    if (isFormData) {
      return errorResponse(400, '请使用二进制上传，不支持 form-data');
    }

    let finalFilename = filenameFromQuery || `upload-${Date.now()}`;
    const fileType = getContentType(finalFilename);

    const arrayBuffer = await c.req.arrayBuffer();

    const uploadUrl = `${SUPABASE_URL}/storage/v1/object/${bucketName}/${finalFilename}`;

    const uploadRes = await fetch(uploadUrl, {
      method: 'POST',
      headers: {
        apikey: SUPABASE_SERVICE_ROLE_KEY,
        'x-upsert': 'true',
        'Content-Type': fileType,
      },
      body: arrayBuffer,
    });

    if (!uploadRes.ok) {
      const errText = await uploadRes.text();
      return errorResponse(400, `上传失败：${errText}`);
    }

    const publicUrl = `${SUPABASE_URL}/storage/v1/object/public/${bucketName}/${finalFilename}`;
    return successResponse({
      filename: finalFilename,
      contentType: fileType,
      downloadUrl: publicUrl,
    });
  } catch (err: any) {
    return errorResponse(500, err.message);
  }
});

// ==========================
// 2. 读取文本文件
// ==========================
router.get('/text/:filename', async (c) => {
  try {
    const SUPABASE_URL = process.env.SUPABASE_URL;
    const SUPABASE_SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY;
    const filename = c.req.param('filename');
    const fileUrl = `${SUPABASE_URL}/storage/v1/object/${bucketName}/${filename}`;

    const fetchRes = await fetch(fileUrl, {
      headers: { apikey: SUPABASE_SERVICE_ROLE_KEY! },
    });
    if (!fetchRes.ok) {
      return errorResponse(404, '文件不存在或读取失败');
    }
    const text = await fetchRes.text();
    return successResponse(text);
  } catch (err: any) {
    return errorResponse(500, err.message);
  }
});

// ==========================
// 3. 文件预览/下载
// ==========================
router.get('/download/:filename', async (c) => {
  try {
    const SUPABASE_URL = process.env.SUPABASE_URL;
    const SUPABASE_SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY;
    const filename = c.req.param('filename');
    const download = c.req.query('download');
    const isDownload = download === 'true' || download === '1';

    const fileUrl = `${SUPABASE_URL}/storage/v1/object/${bucketName}/${filename}`;
    const fetchRes = await fetch(fileUrl, {
      headers: {
        apikey: SUPABASE_SERVICE_ROLE_KEY!,
        Authorization: `Bearer ${SUPABASE_SERVICE_ROLE_KEY!}`,
      },
    });

    if (!fetchRes.ok) {
      return c.text('File not found', 404);
    }

    const contentType = fetchRes.headers.get('Content-Type') || getContentType(filename);
    const headers: Record<string, string> = {
      'Content-Type': contentType,
    };
    if (isDownload) {
      headers['Content-Disposition'] = `attachment; filename="${filename}"`;
    }

    const arrayBuffer = await fetchRes.arrayBuffer();
    return c.body(arrayBuffer, 200, headers);
  } catch (err: any) {
    return c.text('Server Error', 500);
  }
});

// ==========================
// 4. 删除文件
// ==========================
router.delete('/delete/:filename', async (c) => {
  try {
    const SUPABASE_URL = process.env.SUPABASE_URL;
    const SUPABASE_SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY;
    const filename = c.req.param('filename');
    const deleteUrl = `${SUPABASE_URL}/storage/v1/object/${bucketName}/${filename}`;

    const fetchRes = await fetch(deleteUrl, {
      method: 'DELETE',
      headers: {
        apikey: SUPABASE_SERVICE_ROLE_KEY!,
        Authorization: `Bearer ${SUPABASE_SERVICE_ROLE_KEY!}`,
      },
    });

    if (!fetchRes.ok) {
      const errText = await fetchRes.text();
      return errorResponse(400, `删除失败: ${errText}`);
    }
    return successResponse('文件删除成功');
  } catch (err: any) {
    return errorResponse(500, err.message);
  }
});

export default router;