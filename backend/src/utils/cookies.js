export const AUTH_COOKIE_NAME = 'vibeops_token';
export const OAUTH_STATE_COOKIE_NAME = 'vibeops_oauth_state';

export const AUTH_COOKIE_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
export const OAUTH_STATE_TTL_MS = 10 * 60 * 1000;

function isProduction() {
  return process.env.NODE_ENV === 'production';
}

export function getAuthCookieOptions() {
  return {
    httpOnly: true,
    secure: isProduction(),
    sameSite: 'strict',
    path: '/',
    maxAge: AUTH_COOKIE_MAX_AGE_MS,
  };
}

export function getAuthCookieClearOptions() {
  return {
    httpOnly: true,
    secure: isProduction(),
    sameSite: 'strict',
    path: '/',
  };
}

export function getOAuthStateCookieOptions() {
  return {
    httpOnly: true,
    secure: isProduction(),
    sameSite: 'lax',
    path: '/auth',
    maxAge: OAUTH_STATE_TTL_MS,
  };
}

export function getOAuthStateCookieClearOptions() {
  return {
    httpOnly: true,
    secure: isProduction(),
    sameSite: 'lax',
    path: '/auth',
  };
}
