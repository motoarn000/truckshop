const express = require('express');
const cors = require('cors');
const { Pool } = require('pg');
require('dotenv').config();
const path = require('path');


const app = express();
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));
function requireAdmin(req, res, next) {
  const t = req.header('x-admin-token') || req.query.token;
  if (!t || t !== process.env.ADMIN_TOKEN) return res.status(401).json({ error: 'unauthorized' });
  next();
}

app.use(cors({ origin: process.env.CORS_ORIGIN || '*' }));

const pool = new Pool({ connectionString: process.env.DATABASE_URL });

app.get('/health', async (_req, res) => {
  const r = await pool.query('select 1 as ok');
  res.json({ ok: r.rows[0].ok === 1 });
});

app.get('/menus', async (req, res) => {
  const { date } = req.query; // YYYY-MM-DD
  const { rows } = await pool.query(
    `select m.id, m.date, m.cutoff_time_break, m.cutoff_time_lunch,
            json_agg(json_build_object(
              'id', mi.id, 'name', mi.name, 'price_amount', mi.price_amount,
              'currency', mi.price_currency, 'stock', mi.stock,
              'photo_url', mi.photo_url, 'extras_options', mi.extras_options
            ) order by mi.name) as items
     from menus m
     left join menu_items mi on mi.menu_id = m.id
     where m.date = $1 and m.published = true
     group by m.id`,
    [date]
  );
  res.json(rows[0] || { items: [] });
});
// GET admin/orders?date=YYYY-MM-DD
app.get('/admin/orders', requireAdmin, async (req, res) => {
  const { date } = req.query;
  const target = date || new Date().toISOString().slice(0,10);
  try {
    const q = `
      SELECT
        o.id,
        o.created_at,
        o.target_date,
        o.pickup_slot,
        o.status,
        o.fulfillment_status,
        u.name AS user_name,
        u.phone AS user_phone,
        json_agg(
          json_build_object(
            'name', mi.name,
            'qty', oi.qty,
            'price', mi.price_amount,
            'currency', mi.price_currency
          )
        ) AS items
      FROM orders o
      JOIN users u ON u.id = o.user_id
      JOIN order_items oi ON oi.order_id = o.id
      JOIN menu_items mi ON mi.id = oi.item_id

      WHERE o.target_date = $1
      GROUP BY o.id, u.name, u.phone
      ORDER BY o.created_at ASC;
    `;
    const { rows } = await pool.query(q, [target]);
    res.json(rows);
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: 'db_error' });
  }
});

// POST admin/orders/:id/advance  (queued -> preparing -> ready -> completed)
app.post('/admin/orders/:id/advance', requireAdmin, async (req, res) => {
  const { id } = req.params;
  try {
    const cur = await pool.query('SELECT fulfillment_status FROM orders WHERE id = $1', [id]);
    if (cur.rowCount === 0) return res.status(404).json({ error: 'not_found' });

    const flow = ['queued', 'preparing', 'ready', 'completed'];
    const current = cur.rows[0].fulfillment_status || 'queued';
    const idx = Math.max(0, flow.indexOf(current));
    const next = flow[Math.min(idx + 1, flow.length - 1)];

    const upd = await pool.query(
      'UPDATE orders SET fulfillment_status = $1 WHERE id = $2 RETURNING *',
      [next, id]
    );
    res.json(upd.rows[0]);
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: 'db_error' });
  }
});

// Optional: set a specific status
app.post('/admin/orders/:id/status', requireAdmin, async (req, res) => {
  const { id } = req.params;
  const { fulfillment_status } = req.body; // queued|preparing|ready|completed
  try {
    const upd = await pool.query(
      'UPDATE orders SET fulfillment_status = $1 WHERE id = $2 RETURNING *',
      [fulfillment_status, id]
    );
    if (upd.rowCount === 0) return res.status(404).json({ error: 'not_found' });
    res.json(upd.rows[0]);
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: 'db_error' });
  }
});
 
// ---------- NEW CODE BELOW ----------

// helper: get or create a user by phone
async function getOrCreateUser(client, { name, phone, role, class_name }) {
  const sel = await client.query('select id from users where phone = $1 limit 1', [phone]);
  if (sel.rowCount > 0) return sel.rows[0].id;
  const ins = await client.query(
    'insert into users (name, phone, role, class_name) values ($1,$2,$3,$4) returning id',
    [name, phone, role, class_name || null]
  );
  return ins.rows[0].id;
}

// create order
app.post('/orders', async (req, res) => {
  try {
    const { user, role, class_name, target_date, pickup_slot, currency, items } = req.body;
    if (!user?.name || !user?.phone || !role || !target_date || !pickup_slot || !Array.isArray(items) || items.length === 0) {
      return res.status(400).json({ error: 'missing required fields' });
    }

    const ids = items.map(i => i.item_id);
    const { rows: dbItems } = await pool.query(
      'select id, price_amount, price_currency, extras_options from menu_items where id = any($1::uuid[])',
      [ids]
    );
    const byId = new Map(dbItems.map(r => [r.id, r]));
    let total = 0;
    const lines = items.map(i => {
      const dbi = byId.get(i.item_id);
      if (!dbi) throw new Error('invalid item');
      if (currency && currency !== dbi.price_currency) throw new Error('mixed currency not supported');
      const extrasArr = Array.isArray(i.extras) ? i.extras : [];
      const options = Array.isArray(dbi.extras_options) ? dbi.extras_options : [];
      const extrasDelta = extrasArr.reduce((sum, id) => {
        const opt = options.find(o => o.id === id);
        return sum + (opt?.price_delta || 0);
      }, 0);
      const unit = Number(dbi.price_amount) + extrasDelta;
      const lineTotal = unit * Number(i.qty || 0);
      total += lineTotal;
      return { item_id: i.item_id, qty: Number(i.qty || 0), unit_price: unit, line_total: lineTotal, extras: extrasArr };
    });

    const client = await pool.connect();
    try {
      await client.query('begin');
      const userId = await getOrCreateUser(client, { name: user.name, phone: user.phone, role, class_name });
      const insOrder = await client.query(
        `insert into orders (user_id, target_date, role, class_name, pickup_slot, status, fulfillment_status, total_amount, currency)
         values ($1,$2,$3,$4,$5,'awaiting_confirmation','queued',$6,$7)
         returning id`,
        [userId, target_date, role, class_name || null, pickup_slot, total, currency || dbItems[0]?.price_currency || 'USD']
      );
      const orderId = insOrder.rows[0].id;

      for (const ln of lines) {
        await client.query(
          `insert into order_items (order_id, item_id, qty, unit_price, line_total, extras)
           values ($1,$2,$3,$4,$5,$6)`,
          [orderId, ln.item_id, ln.qty, ln.unit_price, ln.line_total, JSON.stringify(ln.extras)]
        );
      }

      await client.query('commit');
      res.json({ order_id: orderId, total_amount: total, currency: currency || dbItems[0]?.price_currency || 'USD' });
    } catch (e) {
      await client.query('rollback');
      throw e;
    } finally {
      client.release();
    }
  } catch (err) {
    res.status(400).send(`error: ${err.message}`);
  }
});

// attach manual payment
app.post('/manual-payments', async (req, res) => {
  try {
    const { order_id, method, transaction_code } = req.body;
    if (!order_id || !method || !transaction_code) return res.status(400).json({ error: 'missing fields' });

    await pool.query(
      `insert into manual_payments (order_id, method, transaction_code) values ($1,$2,$3)`,
      [order_id, method, transaction_code]
    );
    await pool.query(`update orders set status='paid' where id = $1`, [order_id]);
    res.json({ ok: true });
  } catch (e) {
    res.status(400).send(`error: ${e.message}`);
  }
});

// list orders by phone
app.get('/orders/mine', async (req, res) => {
  const { phone } = req.query;
  if (!phone) return res.status(400).json({ error: 'phone required' });
  const { rows } = await pool.query(
    `select o.id, o.target_date, o.pickup_slot, o.status, o.fulfillment_status, o.total_amount, o.currency
     from orders o
     join users u on u.id = o.user_id
     where u.phone = $1
     order by o.created_at desc`,
    [phone]
  );
  res.json(rows);
});

// ---------- END NEW CODE ----------
// upsert menu for a date
app.post('/admin/menus/upsert', requireAdmin, async (req, res) => {
  const { date, cutoff_time_break, cutoff_time_lunch, published } = req.body;
  if (!date || !cutoff_time_break || !cutoff_time_lunch) return res.status(400).json({ error: 'missing fields' });
  const { rows } = await pool.query(
    `insert into menus(date, cutoff_time_break, cutoff_time_lunch, published)
     values ($1,$2,$3,$4)
     on conflict (date) do update
       set cutoff_time_break = excluded.cutoff_time_break,
           cutoff_time_lunch = excluded.cutoff_time_lunch,
           published = excluded.published
     returning *`,
    [date, cutoff_time_break, cutoff_time_lunch, !!published]
  );
  res.json(rows[0]);
});

// upsert (or add) a menu item by (date + name)
app.post('/admin/menu-items/upsert', requireAdmin, async (req, res) => {
  const { date, name, description, price_amount, price_currency, stock, extras_options } = req.body;
  if (!date || !name || !price_amount || !price_currency) return res.status(400).json({ error: 'missing fields' });

  const { rows: m } = await pool.query('select id from menus where date = $1', [date]);
  if (m.length === 0) return res.status(400).json({ error: 'menu not found for date' });
  const menu_id = m[0].id;

  const { rows: exists } = await pool.query('select id from menu_items where menu_id=$1 and name=$2 limit 1', [menu_id, name]);
  if (exists.length > 0) {
    const { rows: upd } = await pool.query(
      `update menu_items
         set description = coalesce($3, description),
             price_amount = coalesce($4, price_amount),
             price_currency = coalesce($5, price_currency),
             stock = coalesce($6, stock),
             extras_options = coalesce($7, extras_options)
       where id = $1
       returning *`,
      [exists[0].id, menu_id, description ?? null, price_amount ?? null, price_currency ?? null, stock ?? null, extras_options ?? null]
    );
    return res.json(upd[0]);
  } else {
    const { rows: ins } = await pool.query(
      `insert into menu_items(menu_id, name, description, price_amount, price_currency, stock, extras_options)
       values ($1,$2,$3,$4,$5,$6,$7)
       returning *`,
      [menu_id, name, description ?? null, price_amount, price_currency, stock ?? null, extras_options ?? '[]']
    );
    return res.json(ins[0]);
  }
});

app.listen(process.env.PORT, () =>
  console.log(`API running on http://localhost:${process.env.PORT}`)
);


