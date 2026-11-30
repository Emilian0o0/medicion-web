import { readFile } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';
import { hashPassword } from './auth.mjs';
import { nombreDisponible } from './usuarios.mjs';

// carga datos guardados
export async function cargarDatos(client) {
  const counts = await client.query(`SELECT
    (SELECT count(*) FROM medicion.usuario) AS usuarios,
    (SELECT count(*) FROM medicion.cajero) AS cajeros,
    (SELECT count(*) FROM medicion.centro) AS centros,
    (SELECT count(*) FROM medicion.periodo_evaluacion) AS periodos,
    (SELECT count(*) FROM medicion.tarea) AS tareas,
    (SELECT count(*) FROM medicion.cajero_periodo) AS participaciones`);
  if (Object.values(counts.rows[0]).some(value => Number(value) !== 0)) return null;
  const snapshot = JSON.parse(await readFile(new URL('./datos-actuales.json', import.meta.url), 'utf8'));
  const generated = !process.env.DEMO_PASSWORD;
  const password = process.env.DEMO_PASSWORD || randomBytes(18).toString('base64url');
  if (password.length < 10 || password.length > 128)
    throw Error('La clave de demostracion debe tener entre 10 y 128 caracteres.');

  await client.query('DELETE FROM medicion.regla_criterio');
  await client.query('DELETE FROM medicion.criterio');
  const assignments = snapshot.cajero.map(row => ({ cajero_id: row.cajero_id, supervisor_id: row.supervisor_id }));
  for (const row of snapshot.cajero) row.supervisor_id = null;
  const usuarios = new Set();
  for (const row of snapshot.usuario) {
    row.password_hash = await hashPassword(password);
    row.nombre_usuario = nombreDisponible(row.nombre, usuarios);
  }
  for (const row of snapshot.aviso_tarea) {
    if (row.estado === 'Pendiente') row.estado = 'Cancelado';
  }
  const order = ['criterio', 'regla_criterio', 'centro', 'cajero', 'usuario',
    'periodo_evaluacion', 'cajero_periodo', 'medicion_criterio_cajero',
    'operacion_sicatel_diaria', 'tarea', 'aviso_tarea'];
  const identities = { regla_criterio: 'regla_id', centro: 'centro_id', cajero: 'cajero_id',
    usuario: 'usuario_id', periodo_evaluacion: 'periodo_id', tarea: 'tarea_id' };
  for (const table of order) {
    const rows = snapshot[table];
    if (!Array.isArray(rows)) throw Error('Faltan datos de ' + table);
    for (let i = 0; i < rows.length; i += 500) {
      await client.query(
        `INSERT INTO medicion.${table} OVERRIDING SYSTEM VALUE
        SELECT * FROM json_populate_recordset(NULL::medicion.${table}, $1::json)`,
        [JSON.stringify(rows.slice(i, i + 500))],
      );
    }
    const identity = identities[table];
    if (identity && rows.length) {
      await client.query(
        `SELECT setval(pg_get_serial_sequence('medicion.${table}', $1),
          (SELECT max(${identity}) FROM medicion.${table}), true)`,
        [identity],
      );
    }
  }
  for (const row of assignments) {
    await client.query('UPDATE medicion.cajero SET supervisor_id=$1 WHERE cajero_id=$2',
      [row.supervisor_id, row.cajero_id]);
  }
  const summary = Object.fromEntries(order.map(table => [table, snapshot[table].length]));
  return { summary, password, generated };
}
