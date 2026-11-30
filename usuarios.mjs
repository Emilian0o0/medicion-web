import { nombreBase } from './public/nombres.js';

export { nombreBase };

// asigna nombres únicos
export function nombreDisponible(nombre, usados) {
  const base = nombreBase(nombre);
  let valor = base;
  let numero = 2;
  while (usados.has(valor)) valor = base + numero++;
  usados.add(valor);
  return valor;
}

// actualiza cuentas existentes
export async function actualizarUsuarios(client) {
  await client.query('ALTER TABLE medicion.usuario ADD COLUMN IF NOT EXISTS nombre_usuario text');
  const { rows } = await client.query('SELECT usuario_id,nombre,nombre_usuario FROM medicion.usuario ORDER BY usuario_id FOR UPDATE');
  const usados = new Set(rows.map(row => row.nombre_usuario).filter(Boolean));
  for (const row of rows) {
    if (!row.nombre_usuario) {
      const usuario = nombreDisponible(row.nombre, usados);
      await client.query('UPDATE medicion.usuario SET nombre_usuario=$1 WHERE usuario_id=$2', [usuario, row.usuario_id]);
    }
  }
  await client.query('CREATE UNIQUE INDEX IF NOT EXISTS ix_usuario_nombre_usuario ON medicion.usuario(nombre_usuario)');
  await client.query('ALTER TABLE medicion.usuario ALTER COLUMN nombre_usuario SET NOT NULL');
}
