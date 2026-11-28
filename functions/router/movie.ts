import { Hono } from 'hono';
import { withDb } from '../db';
import { getSafeTable, strCut, getFirstLetter } from '../utils';
import { successResponse, errorResponse } from '../middleware';

const router = new Hono();

// ==========================
// 视频列表
// ==========================
router.get('/list', async (c) => {
  try {
    const result = await withDb(async (conn) => {
      const page = Math.max(1, parseInt(c.req.query('page') || '1') || 1);
      const size = Math.min(50, Math.max(1, parseInt(c.req.query('size') || '20') || 20));
      const offset = (page - 1) * size;
      const type = c.req.query('type');
      const pid = c.req.query('pid');
      const year = c.req.query('year');
      const area = c.req.query('area');
      const lang = c.req.query('lang');
      const clazz = c.req.query('class');
      const letter = c.req.query('letter');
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

      const [rows] = await conn.query(
        `SELECT * FROM ${table} ${where} ORDER BY vod_time DESC LIMIT ? OFFSET ?`,
        [...params, size, offset]
      );
      return rows;
    });

    return c.json(successResponse(result));
  } catch (e) {
    return c.json(errorResponse('server_error', 500, (e as Error).message), 500);
  }
});

// ==========================
// 视频详情
// ==========================
router.get('/detail/:id', async (c) => {
  try {
    const id = c.req.param('id');
    if (!id) {
      return c.json(errorResponse('invalid_param', 400, 'id 不能为空'), 400);
    }

    const row = await withDb(async (conn) => {
      const table = getSafeTable(c.req.query('table') || 'vod_dytt');
      const [rows] = await conn.query(`SELECT * FROM ${table} WHERE vod_id = ?`, [id]);
      return (rows as any[])[0];
    });

    if (!row) {
      return c.json(errorResponse('not_found', 404, '视频不存在'), 404);
    }

    return c.json(successResponse(row));
  } catch (e) {
    return c.json(errorResponse('server_error', 500, (e as Error).message), 500);
  }
});

// ==========================
// 搜索
// ==========================
router.get('/search', async (c) => {
  try {
    const rows = await withDb(async (conn) => {
      const keyword = c.req.query('keyword') || '';
      const page = Math.max(1, parseInt(c.req.query('page') || '1') || 1);
      const size = Math.min(50, Math.max(1, parseInt(c.req.query('size') || '20') || 20));
      const offset = (page - 1) * size;
      const table = getSafeTable(c.req.query('table') || 'vod_dytt');
      const ENGLISH_NUM_REG = /^[A-Za-z0-9]+$/;

      if (ENGLISH_NUM_REG.test(keyword)) {
        const letterKw = `${keyword.toUpperCase()}%`;
        const sql = `
          SELECT vod_id,type_name,vod_name,vod_sub,vod_class,vod_pic,vod_actor,vod_director,
                 vod_time,vod_area,vod_lang,vod_year,vod_douban_score,vod_remarks,
                 vod_score,vod_content,vod_play_url
          FROM ${table}
          WHERE vod_name_letter LIKE ?
          ORDER BY vod_time DESC
          LIMIT ? OFFSET ?
        `;
        const [rows] = await conn.query(sql, [letterKw, size, offset]);
        return rows;
      } else {
        const kw = `%${keyword}%`;
        const sql = `
          SELECT t1.vod_id,t1.type_name,t1.vod_name,t1.vod_sub,t1.vod_class,t1.vod_pic,
                 t1.vod_actor,t1.vod_director,t1.vod_time,t1.vod_area,t1.vod_lang,t1.vod_year,
                 t1.vod_douban_score,t1.vod_remarks,t1.vod_score,t1.vod_content,t1.vod_play_url
          FROM ${table} t1
          INNER JOIN (
              SELECT DISTINCT vod_id, vod_time
              FROM (
                  SELECT vod_id, vod_time FROM ${table} WHERE vod_name LIKE ?                 
                  UNION ALL
                  SELECT vod_id, vod_time FROM ${table} WHERE vod_actor LIKE ?
                  UNION ALL
                  SELECT vod_id, vod_time FROM ${table} WHERE vod_director LIKE ?
              ) AS union_result
              ORDER BY vod_time DESC
              LIMIT ? OFFSET ?
          ) t2 ON t1.vod_id = t2.vod_id
          ORDER BY t1.vod_time DESC;
        `;
        const [rows] = await conn.query(sql, [kw, kw, kw, kw, size, offset]);
        return rows;
      }
    });

    return c.json(successResponse(rows));
  } catch (e) {
    return c.json(errorResponse('server_error', 500, (e as Error).message), 500);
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
      return c.json(errorResponse('forbidden', 403, '无权限'), 403);
    }
    if (!apiUrl) {
      return c.json(errorResponse('invalid_config', 400, '未配置采集地址'), 400);
    }

    const first = await fetch(`${apiUrl}&pg=1`);
    if (!first.ok) {
      return c.json(errorResponse('external_error', 500, '采集接口访问失败'), 500);
    }

    const data = await first.json() as any;
    const list = data.list || [];

    if (list.length === 0) {
      return c.json(successResponse({ msg: '暂无数据可同步', count: 0 }));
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

    return c.json(successResponse({
      msg: '同步完成',
      count: list.length,
    }));
  } catch (e) {
    return c.json(errorResponse('sync_error', 500, (e as Error).message), 500);
  }
});

/**
 * 批量补全 vod_name_letter 拼音首字母
 * 每批200条，单次接口最多处理2000条，批量SQL更新
 */
router.get('/refresh', async (c) => {
  try {
    const token = c.req.query('token');
    const table = getSafeTable(c.req.query('table') || 'vod_dytt');

    if (!process.env.SYNC_TOKEN || token !== process.env.SYNC_TOKEN) {
      console.log(`[批量补全] 权限校验失败，非法token请求`);
      return c.json(errorResponse('forbidden', 403, '无操作权限'), 403);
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
    return c.json(successResponse({
      batchSize: BATCH_SIZE,
      maxOnceLimit: MAX_HANDLE_TOTAL,
      actualUpdated: totalUpdateCount,
      msg: totalUpdateCount > 0 ? `成功更新${totalUpdateCount}条视频拼音首字母` : '暂无需要补全的数据'
    }));
  } catch (err) {
    return c.json(errorResponse('batch_update_error', 500, (err as Error).message), 500);
  }
});

export default router;