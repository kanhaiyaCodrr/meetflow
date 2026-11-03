import { randomUUID } from 'node:crypto';

const base = 'http://127.0.0.1:4000';
const stamp = Date.now() + '-' + Math.floor(Math.random() * 10000);
const password = 'ChatTestPassword9';

async function api(method, path, { token, body } = {}) {
  const response = await fetch(base + path, {
    method,
    headers: { 'content-type': 'application/json', ...(token ? { authorization: 'Bearer ' + token } : {}) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return { status: response.status, json: await response.json() };
}

async function register(name) {
  const response = await api('POST', '/api/auth/register', {
    body: { name, email: name.replaceAll(' ', '.').toLowerCase() + '.' + stamp + '@dev.meetflow.test', password },
  });
  if (response.status !== 201) throw new Error('Could not register: ' + response.json.message);
  return response.json.data.accessToken;
}

try {
  const hostToken = await register('Chat Host');
  const guestToken = await register('Chat Guest');
  
  const created = await api('POST', '/api/meetings', { token: hostToken, body: { title: 'Chat test ' + stamp } });
  console.log('Create meeting status:', created.status);
  console.log('Create meeting body:', JSON.stringify(created.json, null, 2));
  
  const code = created.json.data?.code;
  
  const hostJoin = await api('POST', '/api/meetings/' + code + '/join', { token: hostToken, body: { displayName: 'Chat Host' } });
  console.log('Host join status:', hostJoin.status);
  console.log('Host join body:', JSON.stringify(hostJoin.json, null, 2));
  
  const guestJoin = await api('POST', '/api/meetings/' + code + '/join', { token: guestToken, body: { displayName: 'Chat Guest' } });
  console.log('Guest join status:', guestJoin.status);
  console.log('Guest join body:', JSON.stringify(guestJoin.json, null, 2));
  
} catch (e) {
  console.error('Error:', e.message, e.stack);
}