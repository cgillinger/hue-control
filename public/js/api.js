// Thin API client. Cookies carry the session, so every call is same-origin with
// credentials. Errors throw with the server's Swedish message and code.

async function req(method, path, body) {
  const res = await fetch('/api' + path, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : {},
    credentials: 'same-origin',
    body: body ? JSON.stringify(body) : undefined,
  });
  let data = null;
  try {
    data = await res.json();
  } catch {
    /* empty body */
  }
  if (res.status === 401 && !path.startsWith('/auth/')) {
    // The session ended (expired, or the user was removed): back to sign-in.
    location.reload();
  }
  if (!res.ok) {
    const err = new Error(data?.error || `Något gick fel (${res.status})`);
    err.status = res.status;
    err.code = data?.code;
    throw err;
  }
  return data;
}

export const api = {
  version: () => req('GET', '/version'),
  me: () => req('GET', '/auth/me'),
  login: (name, pin) => req('POST', '/auth/login', { name, pin }),
  logout: () => req('POST', '/auth/logout'),

  status: () => req('GET', '/hue/status'),
  rooms: () => req('GET', '/hue/rooms'),
  setRoom: (id, state) => req('PUT', `/hue/rooms/${id}`, state),
  roomLights: (id) => req('GET', `/hue/rooms/${id}/lights`),
  setOrder: (scope, ids) => req('PUT', `/hue/order/${scope}`, { ids }),
  lights: () => req('GET', '/hue/lights'), // admin
  setLight: (id, state) => req('PUT', `/hue/lights/${id}`, state),

  startShow: (id, show, durationMs) => req('POST', `/hue/lights/${id}/show`, { show, durationMs }),
  stopShow: (id) => req('DELETE', `/hue/lights/${id}/show`),

  findLight: (id) => req('POST', `/hue/lights/${id}/find`),
  stopFinding: (id) => req('DELETE', `/hue/lights/${id}/find`),

  // lamps on the bridge (admin)
  lamps: () => req('GET', '/lamps'),
  addLamp: (lamp) => req('POST', '/lamps', lamp),
  lampSearch: () => req('GET', '/lamps/search'),
  lampHistory: (id) => req('GET', `/lamps/${id}/history`),
  removeLamp: (id) => req('DELETE', `/lamps/${id}`),

  // schedules
  schedules: () => req('GET', '/schedules'),
  createSchedule: (s) => req('POST', '/schedules', s),
  updateSchedule: (id, s) => req('PUT', `/schedules/${id}`, s),
  deleteSchedule: (id) => req('DELETE', `/schedules/${id}`),
  runSchedule: (id) => req('POST', `/schedules/${id}/run`),

  // wall switches (admin)
  switches: () => req('GET', '/switches'),
  setButton: (id, n, body) => req('PUT', `/switches/${id}/buttons/${n}`, body),
  renameSwitch: (id, name) => req('PUT', `/switches/${id}/name`, { name }),
  restoreSwitch: (id, revision) => req('POST', `/switches/${id}/restore`, { revision }),

  // users (admin)
  users: () => req('GET', '/users'),
  createUser: (u) => req('POST', '/users', u),
  updateUser: (id, u) => req('PUT', `/users/${id}`, u),
  deleteUser: (id) => req('DELETE', `/users/${id}`),

  // bridge setup + routines (admin)
  discover: () => req('GET', '/hue/discover'),
  pair: (body) => req('POST', '/hue/pair', body || {}),
  behaviors: () => req('GET', '/hue/behaviors'),
  setBehavior: (id, enabled) => req('PUT', `/hue/behaviors/${id}`, { enabled }),
  overrides: () => req('GET', '/hue/overrides'),
  restoreOverride: (id) => req('POST', `/hue/overrides/${id}/restore`),
};
