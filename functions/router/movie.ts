import { Hono } from 'hono';
import { withDb } from '../db';
import { RowDataPacket } from 'mysql2/promise';
import {
  getSafeTable,
  strCut,
  getFirstLetter,
  successResponse,
  errorResponse,
  pageResponse,
} from '../utils';

const router = new Hono();

// ==========================
// 视频列表
// ==========================
router.get('/list', async (c) => {
  try {
    const page = Math.max(1, parseInt(c.req.query('page') || '1') || 1);
    const size = Math.min(50, Math.max(1, parseInt(c.req.query('size') || '20') || 20));

    const { rows, total } = await withDb(async (conn) => {
      const offset = (page - 1) * size;
      const type = c.req.query('type');
      const pid = c.req.query('pid');
      const year = c.req.query('year');
      const area = c.req.query('area');
      const lang = c.req.query('lang');
      const clazz = c.req.query('class');
      const letter = c.req.query('letter');
      const withCount = c.req.query('count') != '0'
      const table = getSafeTable(c.req.query('table') || 'vod_dytt');

      let where = 'WHERE 1=1';
      const params: any[] = [];

      if (type) {
        where += ' AND type_id = ?';
        params.push(type);
      }
      if (pid) {
        where += ' AND type_id_1 = ?';
        params.push(pid);
      }
      if (year) {
        where += ' AND vod_year = ?';
        params.push(year);
      }
      if (area) {
        where += ' AND vod_area = ?';
        params.push(area);
      }
      if (lang) {
        where += ' AND vod_lang = ?';
        params.push(lang);
      }
      if (clazz) {
        where += ' AND vod_class like ?';
        params.push(`%${clazz}%`);
      }
      if (letter) {
        where += ' AND vod_letter = ?';
        params.push(letter.toUpperCase());
      }

      const [rows] = await conn.query<RowDataPacket[]>(
        `SELECT 
          vod_id,type_name,vod_name,vod_sub,vod_class,vod_pic,vod_actor,vod_director,
          vod_time,vod_area,vod_lang,vod_year,vod_douban_score,vod_remarks,
          vod_score
        FROM ${table} ${where} ORDER BY vod_time DESC LIMIT ? OFFSET ?`,
        [...params, size, offset]
      );

      let total = 0
      if (withCount) {
        const [countRows] = await conn.query(
          `SELECT COUNT(*) AS total FROM ${table} ${where}`,
          params
        );
        total = (countRows as any[])[0]?.total || 0;
      }

      return { rows, total };
    });

    return pageResponse(rows, total, page, size);
  } catch (e) {
    return errorResponse(500, (e as Error).message);
  }
});

// ==========================
// 视频详情
// ==========================
router.get('/detail/:id', async (c) => {
  try {
    const id = c.req.param('id');
    if (!id) {
      return errorResponse(400, 'id 不能为空');
    }

    const row = await withDb(async (conn) => {
      const table = getSafeTable(c.req.query('table') || 'vod_dytt');
      const [rows] = await conn.query(`SELECT         
          vod_id,type_name,vod_name,vod_sub,vod_class,vod_pic,vod_actor,vod_director,
          vod_time,vod_area,vod_lang,vod_year,vod_douban_score,vod_remarks,
          vod_score,vod_content,vod_play_url
        FROM ${table} WHERE vod_id = ?`, [id]);
      return (rows as any[])[0];
    });

    if (!row) {
      return errorResponse(404, '视频不存在');
    }

    return successResponse(row);
  } catch (e) {
    return errorResponse(500, (e as Error).message);
  }
});

// ==========================
// 搜索
// ==========================
router.get('/search', async (c) => {
  try {
    const keyword = (c.req.query('keyword') || '').trim();
    const page = Math.max(1, parseInt(c.req.query('page') || '1') || 1);
    const size = Math.min(50, Math.max(1, parseInt(c.req.query('size') || '20') || 20));
    const withCount = c.req.query('count') !== '0';
    const offset = (page - 1) * size;
    const table = getSafeTable(c.req.query('table') || 'vod_dytt');
    const ENGLISH_NUM_REG = /^[A-Za-z0-9]+$/;

    // 关键词为空直接返回空页
    if (!keyword) {
      return pageResponse([], 0, page, size);
    }

    const result = await withDb(async (conn) => {
      let rows: RowDataPacket[] = [];
      let total = 0;
       // ① 单字符：走 vod_letter 索引
      if (keyword.length === 1) {
        const letterKw = keyword.toUpperCase();
        const [r] = await conn.query<RowDataPacket[]>(
          `SELECT vod_id,type_name,vod_name,vod_sub,vod_class,vod_pic,vod_actor,vod_director,
                  vod_time,vod_area,vod_lang,vod_year,vod_douban_score,vod_remarks,vod_score
           FROM ${table}
           WHERE vod_letter = ?
           ORDER BY vod_time DESC
           LIMIT ? OFFSET ?`,
          [letterKw, size, offset]
        );
        rows = r;

        if (withCount) {
          const [cr] = await conn.query<RowDataPacket[]>(
            `SELECT COUNT(*) AS total FROM ${table} WHERE vod_letter = ?`,
            [letterKw]
          );
          total = (cr as any[])[0]?.total || 0;
        }
        return { rows, total };
      }
      // 英文/数字：继续走拼音首字母索引
      if (ENGLISH_NUM_REG.test(keyword)) {
        const letterKw = `${keyword.toUpperCase()}%`;
        const [r] = await conn.query<RowDataPacket[]>(
          `SELECT vod_id,type_name,vod_name,vod_sub,vod_class,vod_pic,vod_actor,vod_director,
                  vod_time,vod_area,vod_lang,vod_year,vod_douban_score,vod_remarks,vod_score
           FROM ${table}
           WHERE vod_name_letter LIKE ?
           ORDER BY vod_time DESC
           LIMIT ? OFFSET ?`,
          [letterKw, size, offset]
        );
        rows = r;

        if (withCount) {
          const [cr] = await conn.query<RowDataPacket[]>(
            `SELECT COUNT(*) AS total FROM ${table} WHERE vod_name_letter LIKE ?`,
            [letterKw]
          );
          total = (cr as any[])[0]?.total || 0;
        }
        return { rows, total };
      }

      // 中文/混合：拆词 + 多字段前缀匹配
      // 按空白拆词，过滤空串，限制词数防止 SQL 过长（最多 5 个词）
      const terms = keyword
        .split(/\s+/)
        .filter(Boolean)
        .slice(0, 5);

      // 每个词生成一组 (vod_name LIKE ? OR vod_actor LIKE ? OR vod_director LIKE ?)
      // 词与词之间用 AND 连接
      const termClauses: string[] = [];
      const termParams: string[] = [];
      for (const term of terms) {
        termClauses.push(
          '(vod_name LIKE ? OR vod_actor LIKE ? OR vod_director LIKE ?)'
        );
        const prefix = `${term}%`;
        termParams.push(prefix, prefix, prefix);
      }
      const whereClause = termClauses.join(' AND ');

      const [r] = await conn.query<RowDataPacket[]>(
        `SELECT vod_id,type_name,vod_name,vod_sub,vod_class,vod_pic,vod_actor,vod_director,
                vod_time,vod_area,vod_lang,vod_year,vod_douban_score,vod_remarks,vod_score,
                LEFT(vod_content, 100) AS vod_content
         FROM ${table}
         WHERE ${whereClause}
         ORDER BY vod_time DESC
         LIMIT ? OFFSET ?`,
        [...termParams, size, offset]
      );
      rows = r;

      if (withCount) {
        const [cr] = await conn.query<RowDataPacket[]>(
          `SELECT COUNT(*) AS total FROM ${table} WHERE ${whereClause}`,
          termParams
        );
        total = (cr as any[])[0]?.total || 0;
      }

      return { rows, total };
    });

    return pageResponse(result.rows, result.total, page, size);
  } catch (e) {
    return errorResponse(500, (e as Error).message);
  }
});
// ==========================
// 采集同步
// ==========================
router.get('/sync', async (c) => {
  try {
    const token = c.req.query('token');
    const table = getSafeTable(c.req.query('table') || 'vod_dytt');
    const apiUrl = c.req.query('api_url') || process.env.API_VOD_URL;

    if (!process.env.SYNC_TOKEN || token !== process.env.SYNC_TOKEN) {
      return errorResponse(403, '无权限');
    }
    if (!apiUrl) {
      return errorResponse(400, '未配置采集地址');
    }

    const first = await fetch(`${apiUrl}&pg=1`);
    if (!first.ok) {
      return errorResponse(500, '采集接口访问失败');
    }

    const data = await first.json() as any;
    const list = data.list || [];

    if (list.length === 0) {
      return successResponse({ msg: '暂无数据可同步', count: 0 });
    }

    await withDb(async (conn) => {
      const batch = list.map((item: any) => [
        item.vod_id,
        item.type_id,
        strCut(item.type_name, 50),
        item.type_id_1,
        strCut(item.vod_name, 255),
        strCut(item.vod_sub, 255),
        strCut(item.vod_en, 255),
        strCut(item.vod_letter, 10),
        strCut(item.vod_class, 100),
        item.vod_pic,
        strCut(item.vod_actor, 500),
        strCut(item.vod_director, 200),
        strCut(item.vod_area, 50),
        strCut(item.vod_lang, 50),
        item.vod_year,
        item.vod_douban_id,
        item.vod_douban_score,
        strCut(item.vod_content, 2000),
        strCut(item.vod_remarks, 255),
        item.vod_score,
        item.vod_play_url,
        item.vod_status,
        item.vod_time,
        getFirstLetter(item.vod_name)
      ]);

      const ph = Array(batch.length).fill('(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)').join(',');

      await conn.query(
        `
        INSERT INTO ${table} (
          vod_id,type_id,type_name,type_id_1,vod_name,vod_sub,vod_en,vod_letter,
          vod_class,vod_pic,vod_actor,vod_director,vod_area,vod_lang,vod_year,
          vod_douban_id,vod_douban_score,vod_content,vod_remarks,vod_score,
          vod_play_url,vod_status,vod_time,vod_name_letter
        ) VALUES ${ph}
        ON DUPLICATE KEY UPDATE 
          type_id=VALUES(type_id),
          type_name=VALUES(type_name),
          vod_name=VALUES(vod_name),
          vod_pic=VALUES(vod_pic),
          vod_play_url=VALUES(vod_play_url),
          vod_time=VALUES(vod_time),
          vod_name_letter=VALUES(vod_name_letter)
      `,
        batch.flat()
      );
    });

    return successResponse({
      msg: '同步完成',
      count: list.length,
    });
  } catch (e) {
    return errorResponse(500, (e as Error).message);
  }
});

// ==========================
// 批量补全
// ==========================
router.get('/refresh', async (c) => {
  try {
    const token = c.req.query('token');
    const table = getSafeTable(c.req.query('table') || 'vod_dytt');

    if (!process.env.SYNC_TOKEN || token !== process.env.SYNC_TOKEN) {
      console.log(`[批量补全] 权限校验失败，非法token请求`);
      return errorResponse(403, '无操作权限');
    }

    const result = await withDb(async (conn) => {
      const BATCH_SIZE = 200;
      const MAX_HANDLE_TOTAL = 2000;
      let totalUpdateCount = 0;
      let offset = 0;
      let batchNo = 1;

      console.log(`\n===== 开始批量补全表【${table}】vod_name_letter =====`);
      console.log(`配置：每批${BATCH_SIZE}条，本次最大处理上限${MAX_HANDLE_TOTAL}条`);

      while (totalUpdateCount < MAX_HANDLE_TOTAL) {
        const startTime = Date.now();
        console.log(`\n【第${batchNo}批】偏移量 offset = ${offset}`);

        const [rows] = await conn.query(
          `SELECT vod_id, vod_name FROM ${table} WHERE (vod_name_letter IS NULL) LIMIT ? OFFSET ?`,
          [BATCH_SIZE, offset]
        );
        const list = rows as Array<{ vod_id: number; vod_name: string }>;
        const fetchCount = list.length;

        if (fetchCount === 0) {
          console.log(`第${batchNo}批未查询到待更新数据，任务提前结束`);
          break;
        }

        const updateData: Array<{ id: number; letter: string }> = list.map(item => ({
          id: item.vod_id,
          letter: getFirstLetter(item.vod_name)
        }));

        const caseStr = updateData.map(item => `WHEN ${item.id} THEN ?`).join(' ');
        const idArr = updateData.map(item => item.id).join(',');
        const params = updateData.map(item => item.letter);

        const updateSql = `
          UPDATE ${table}
          SET vod_name_letter = CASE vod_id ${caseStr} END
          WHERE vod_id IN (${idArr})
        `;
        await conn.query(updateSql, params);

        const costMs = Date.now() - startTime;
        totalUpdateCount += list.length;
        batchNo++;
        offset += BATCH_SIZE;
        console.log(`✅ 第${batchNo}批执行成功，更新${fetchCount}条，耗时：${costMs}ms`);

        await new Promise(resolve => setTimeout(resolve, 50));
      }

      return { totalUpdateCount, BATCH_SIZE, MAX_HANDLE_TOTAL };
    });

    const { totalUpdateCount, BATCH_SIZE, MAX_HANDLE_TOTAL } = result;
    return successResponse({
      batchSize: BATCH_SIZE,
      maxOnceLimit: MAX_HANDLE_TOTAL,
      actualUpdated: totalUpdateCount,
      msg: totalUpdateCount > 0 ? `成功更新${totalUpdateCount}条视频拼音首字母` : '暂无需要补全的数据'
    });
  } catch (err) {
    return errorResponse(500, (err as Error).message);
  }
});

export default router;