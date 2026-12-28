import { HttpError } from '../../core/http-error';

/** Credentials stay on the server; renew once when Fleetx rejects a token. */
export function createFleetxClient(send: typeof fetch = fetch) {
  let token = process.env.FLEETX_ACCESS_TOKEN?.trim() || '';
  let loginRequest: Promise<void> | undefined;

  async function login() {
    const username = process.env.FLEETX_USERNAME;
    const password = process.env.FLEETX_PASSWORD;
    if (!username || !password) throw new HttpError(503, 'Fleetx credentials are not configured.');
    const body = new FormData();
    body.set('username', username);
    body.set('password', password);
    body.set('grant_type', 'password');
    const response = await send('https://api.fleetx.io/api/v1/login', {
      method: 'POST', body, redirect: 'error', signal: AbortSignal.timeout(15000),
      headers: token ? { Authorization: `Bearer ${token}` } : {},
    });
    if (!response.ok) throw new HttpError(502, 'Fleetx authentication failed.');
    const data = await response.json() as { access_token?: unknown } | null;
    if (typeof data?.access_token !== 'string' || !data.access_token.trim()) {
      throw new HttpError(502, 'Fleetx authentication returned an invalid response.');
    }
    token = data.access_token;
  }

  function renew() {
    loginRequest ??= login().finally(() => { loginRequest = undefined; });
    return loginRequest;
  }

  return {
    async live(): Promise<unknown> {
      try {
        if (!token) await renew();
        const request = () => send('https://api.fleetx.io/api/v1/analytics/live', {
          headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
          redirect: 'error', signal: AbortSignal.timeout(15000),
        });
        const sentToken = token;
        let response = await request();
        if (response.status === 401) {
          if (token === sentToken) await renew();
          response = await request();
        }
        if (!response.ok) throw new HttpError(502, 'Fleetx live data is unavailable.');
        return await response.json();
      } catch (error) {
        if (error instanceof HttpError) throw error;
        if (error instanceof Error && error.name === 'TimeoutError') {
          throw new HttpError(504, 'Fleetx request timed out.');
        }
        throw new HttpError(502, 'Fleetx live request failed.');
      }
    },
  };
}
