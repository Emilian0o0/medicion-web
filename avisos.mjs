export function direccionValida(address) {
  if (typeof address !== 'string' || address.length > 254) return false;
  const match = /^([a-z0-9!#$%&'*+/=?^_`{|}~-]+(?:\.[a-z0-9!#$%&'*+/=?^_`{|}~-]+)*)@((?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63})$/i.exec(address);
  return Boolean(match && match[1].length <= 64 &&
    !/(?:^|\.)(?:local|localhost|invalid|example|test|example\.(?:com|net|org))$/i.test(match[2]));
}

// configura mailersend
export function correoMailerSend(env = process.env) {
  const from = env.MAILERSEND_FROM?.trim();
  const apiKey = env.MAILERSEND_API_KEY?.trim();
  if (!from && !apiKey) return null;
  if (!direccionValida(from) || !apiKey) {
    console.warn('Avisos MailerSend desactivados. Revisa la configuración.');
    return null;
  }
  return async function enviarAviso(messageId, message) {
    const response = await fetch('https://api.mailersend.com/v1/email', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify({
        from: { email: from, name: 'Portal Medición' },
        to: message.to.map(email => ({ email })),
        subject: message.subject,
        text: message.text,
      }),
      signal: AbortSignal.timeout(15000),
    });
    if (response.status !== 202) {
      const error = new Error('MailerSend rechazó el aviso');
      error.code = `MAILERSEND_${response.status}`;
      throw error;
    }
  };
}

// configura gmail
export function correoGmail(env = process.env) {
  const from = env.GMAIL_FROM?.trim();
  const clientId = env.GMAIL_CLIENT_ID?.trim();
  const clientSecret = env.GMAIL_CLIENT_SECRET?.trim();
  const refreshToken = env.GMAIL_REFRESH_TOKEN?.trim();
  if (!from && !clientId && !clientSecret && !refreshToken) return null;
  if (!direccionValida(from) || !clientId || !clientSecret || !refreshToken) {
    console.warn('Avisos Gmail desactivados. Revisa la configuración de Gmail.');
    return null;
  }
  return async function enviarAviso(messageId, message) {
    const tokenResponse = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        client_id: clientId,
        client_secret: clientSecret,
        refresh_token: refreshToken,
        grant_type: 'refresh_token',
      }),
      signal: AbortSignal.timeout(15000),
    });
    if (!tokenResponse.ok) throw Object.assign(new Error('Error de autorización Gmail'), { code: `AUTH_${tokenResponse.status}` });
    const { access_token: accessToken } = await tokenResponse.json();
    if (!accessToken) throw new Error('Falta el token de Gmail');
    const subject = Buffer.from(message.subject, 'utf8').toString('base64');
    const body = Buffer.from(message.text, 'utf8').toString('base64').match(/.{1,76}/g)?.join('\r\n') || '';
    const raw = [
      `From: ${from}`,
      `To: ${message.to[0]}`,
      `Subject: =?UTF-8?B?${subject}?=`,
      `Message-ID: <${messageId}@medicion.local>`,
      'MIME-Version: 1.0',
      'Content-Type: text/plain; charset=UTF-8',
      'Content-Transfer-Encoding: base64',
      '',
      body,
    ].join('\r\n');
    const response = await fetch('https://gmail.googleapis.com/gmail/v1/users/me/messages/send', {
      method: 'POST',
      headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ raw: Buffer.from(raw).toString('base64url') }),
      signal: AbortSignal.timeout(15000),
    });
    if (!response.ok) throw Object.assign(new Error('Gmail rechazó el aviso'), { code: `GMAIL_${response.status}` });
  };
}

// configura el correo
export function correoResend(env = process.env) {
  const from = env.RESEND_FROM?.trim();
  const apiKey = env.RESEND_API_KEY?.trim();
  if (!from && !apiKey) return null;
  if (!direccionValida(from) || !apiKey) {
    console.warn('Avisos desactivados. Revisa RESEND_FROM y RESEND_API_KEY.');
    return null;
  }

  return async function enviarAviso(messageId, message) {
    const response = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
        'Idempotency-Key': messageId,
      },
      body: JSON.stringify({ from: `Portal Medición <${from}>`, ...message }),
      signal: AbortSignal.timeout(15000),
    });
    if (!response.ok) {
      const error = new Error('Resend rechazó el aviso');
      error.code = `HTTP_${response.status}`;
      throw error;
    }
    const result = await response.json();
    if (!result?.id) throw new Error('Respuesta de Resend sin identificador');
  };
}

// envía avisos pendientes
export async function procesarAviso(pool, mail) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const { rows } = await client.query(`
      SELECT a.tarea_id, a.mensaje_id, a.destino, a.intentos, t.titulo, t.descripcion,
        t.fecha_limite::text, t.prioridad, s.nombre AS supervisor,
        u.correo_notificaciones AS correo_actual
      FROM medicion.aviso_tarea a
      JOIN medicion.tarea t USING (tarea_id)
      JOIN medicion.usuario s ON s.usuario_id=t.supervisor_id
      LEFT JOIN medicion.usuario u ON u.cajero_id=t.cajero_id AND u.activo
      WHERE a.estado='Pendiente' AND a.proximo_intento <= now()
      ORDER BY a.proximo_intento, a.tarea_id
      LIMIT 1 FOR UPDATE OF a SKIP LOCKED`);
    const aviso = rows[0];
    if (aviso) {
      if (aviso.destino !== aviso.correo_actual || !direccionValida(aviso.destino)) {
        await client.query("UPDATE medicion.aviso_tarea SET estado='Cancelado' WHERE tarea_id=$1", [aviso.tarea_id]);
      } else {
        let failure;
        try {
          await mail(aviso.mensaje_id, {
            to: [aviso.destino],
            subject: `Nueva tarea: ${aviso.titulo.replace(/[\r\n]+/g, ' ')}`,
            text: [
              `${aviso.supervisor} te asignó la siguiente tarea en el portal Medición.`,
              '',
              aviso.titulo,
              aviso.descripcion,
              '',
              `Prioridad: ${aviso.prioridad}`,
              `Fecha límite: ${aviso.fecha_limite}`,
            ].join('\n'),
          });
        } catch (error) {
          failure = String(error.code || 'CORREO').slice(0, 32);
        }
        const attempts = aviso.intentos + 1;
        const state = !failure ? 'Enviado' : attempts >= 3 ? 'Fallido' : 'Pendiente';
        await client.query(`
          UPDATE medicion.aviso_tarea SET estado=$2, intentos=$3, ultimo_error=$4,
            proximo_intento=now() + make_interval(mins => $5),
            enviado_en=CASE WHEN $2='Enviado' THEN now() END
          WHERE tarea_id=$1`, [aviso.tarea_id, state, attempts, failure || null, attempts === 1 ? 1 : 5]);
      }
    }
    await client.query('COMMIT');
    return Boolean(aviso);
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}

// inicia los avisos
export function iniciarAvisos(pool, mail) {
  let stopped = false;
  let timer;
  async function run() {
    let next = 5000;
    try {
      if (await procesarAviso(pool, mail)) next = 0;
    } catch (error) {
      console.error('No se pudo procesar la cola de avisos:', error.code || 'BD');
    } finally {
      if (!stopped) timer = setTimeout(run, next).unref();
    }
  }
  timer = setTimeout(run, 0).unref();
  return () => {
    stopped = true;
    clearTimeout(timer);
  };
}
