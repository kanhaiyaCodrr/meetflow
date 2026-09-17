import { apiOrigin, rawApi, requestData } from './apiClient';

/**
 * Thin wrappers over the REST API. Components never import axios directly —
 * that keeps base URL, auth headers and error shaping in one place
 * (see services/apiClient.js).
 */
export const systemService = {
  health: () => requestData({ url: '/system/health', method: 'GET' }),
  meta: () => requestData({ url: '/system/meta', method: 'GET' }),
  config: () => requestData({ url: '/system/config', method: 'GET' }),
  tables: () => requestData({ url: '/system/db/tables', method: 'GET' }),

  /**
   * Engine.IO handshake over long-polling. Proves the path Socket.IO signaling
   * will use (same origin, same proxy rules) without needing a socket client.
   */
  async socketHandshake() {
    const response = await rawApi.get(`${apiOrigin()}/socket.io/?EIO=4&transport=polling`);
    // Engine.IO prefixes the payload with its packet type ("0" = open).
    return JSON.parse(String(response.data).replace(/^0/, ''));
  },
};
