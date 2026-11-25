import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { AppError } from '../domain/errors.mjs';

const COOKIE = 'submeld_session';
const MAX_AGE = 60 * 60 * 24 * 7;

function equal(left, right) {
  const hash = (value) => createHash('sha256').update(value).digest();
  return timingSafeEqual(hash(left), hash(right));
}

export function sessions(password, secure) {
  const key = randomBytes(32);
  const attempts = new Map();
  const sign = (value) => createHmac('sha256', key).update(value).digest('base64url');
  const cookie = (value, age) =>
    `${COOKIE}=${value}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${age}${secure ? '; Secure' : ''}`;

  function authenticated(request) {
    if (!password) return true;
    const value =
      request.headers.cookie
        ?.split(';')
        .map((part) => part.trim())
        .find((part) => part.startsWith(`${COOKIE}=`))
        ?.slice(COOKIE.length + 1) ?? '';
    const [expiration, nonce, signature] = value.split('.');
    return Boolean(
      nonce &&
      signature &&
      Number(expiration) > Date.now() &&
      equal(sign(`${expiration}.${nonce}`), signature),
    );
  }

  function login(request, provided) {
    const address = request.socket.remoteAddress;
    const now = Date.now();
    const expires = now + 60_000;
    if ((attempts.get(address)?.count ?? 0) >= 8 && attempts.get(address)?.expires > now) {
      throw new AppError('尝试次数过多，一分钟后再试', 429);
    }
    if (password && (typeof provided !== 'string' || !equal(password, provided))) {
      for (const [ip, attempt] of attempts) if (attempt.expires <= now) attempts.delete(ip);
      const previous = attempts.get(address);
      attempts.set(address, {
        count: (previous?.count ?? 0) + 1,
        expires: previous?.expires || expires,
      });
      throw new AppError('密码不正确', 401);
    }
    attempts.delete(address);
    const value = `${now + MAX_AGE * 1000}.${randomBytes(18).toString('base64url')}`;
    return cookie(`${value}.${sign(value)}`, MAX_AGE);
  }

  return { authenticated, login, logout: () => cookie('', 0), required: Boolean(password) };
}
