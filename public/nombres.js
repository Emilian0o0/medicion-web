// forma nombres de usuario
export function nombreBase(nombre) {
  const partes = nombre.normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim().split(/\s+/).filter(Boolean);
  if (!partes.length) return 'usuario.cuenta';
  const primero = partes[0];
  const numero = partes.length > 2 && /^\d+$/.test(partes.at(-1)) ? partes.pop() : '';
  const apellido = partes.length > 1 ? partes.at(-1) : 'usuario';
  return `${primero}.${apellido}${numero}`.slice(0, 100);
}
