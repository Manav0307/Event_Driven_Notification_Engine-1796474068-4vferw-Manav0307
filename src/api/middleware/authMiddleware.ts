import crypto from 'crypto';
import { FastifyReply, FastifyRequest } from 'fastify';
import jwt from 'jsonwebtoken';
import type Redis from 'ioredis';
import { getEnv } from '../../config/env';
import { AppError } from '../../utils/errors';

export type UserRole = 'ADMIN' | 'OPERATOR' | 'SERVICE';

export interface AuthTokenClaims {
  sub: string;
  role: UserRole;
  jti: string;
  type: 'access' | 'refresh';
}

declare module 'fastify' {
  interface FastifyRequest {
    authUser?: AuthTokenClaims;
  }
}

export class AuthService {
  constructor(private readonly redis: Redis | null) {}

  public issueTokenPair(
    subject: string,
    role: UserRole,
  ): {
    access_token: string;
    refresh_token: string;
    expires_in_seconds: number;
  } {
    const env = getEnv();
    const accessJti = crypto.randomUUID();
    const refreshJti = crypto.randomUUID();

    // Enforces Section A10.1A: maximum 1 hour access token TTL
    const accessToken = jwt.sign(
      { sub: subject, role, jti: accessJti, type: 'access' },
      env.JWT_ACCESS_SECRET,
      { expiresIn: '1h' },
    );

    const refreshToken = jwt.sign(
      { sub: subject, role, jti: refreshJti, type: 'refresh' },
      env.JWT_REFRESH_SECRET,
      { expiresIn: '7d' },
    );

    if (this.redis) {
      const hash = crypto.createHash('sha256').update(refreshToken).digest('hex');
      void this.redis
        .set(`auth:refresh:${refreshJti}`, hash, 'EX', 7 * 86400)
        .catch(() => undefined);
    }

    return {
      access_token: accessToken,
      refresh_token: refreshToken,
      expires_in_seconds: 3600,
    };
  }

  public verifyAccessToken(token: string): AuthTokenClaims {
    const env = getEnv();
    try {
      const decoded = jwt.verify(token, env.JWT_ACCESS_SECRET) as AuthTokenClaims;
      if (decoded.type !== 'access') {
        throw new AppError('Invalid token type', 401, 'UNAUTHORIZED');
      }
      return decoded;
    } catch (err) {
      if (err instanceof AppError) throw err;
      throw new AppError('Invalid or expired access token', 401, 'UNAUTHORIZED');
    }
  }

  /**
   * Implements single-use refresh token rotation with reuse detection (Section A10.1A).
   */
  public async rotateRefreshToken(refreshToken: string): Promise<{
    access_token: string;
    refresh_token: string;
    expires_in_seconds: number;
  }> {
    const env = getEnv();
    let decoded: AuthTokenClaims;
    try {
      decoded = jwt.verify(refreshToken, env.JWT_REFRESH_SECRET) as AuthTokenClaims;
    } catch {
      throw new AppError('Invalid or expired refresh token', 401, 'UNAUTHORIZED');
    }

    if (decoded.type !== 'refresh') {
      throw new AppError('Invalid refresh token type', 401, 'UNAUTHORIZED');
    }

    if (this.redis) {
      const key = `auth:refresh:${decoded.jti}`;
      const expectedHash = await this.redis.get(key);
      const actualHash = crypto.createHash('sha256').update(refreshToken).digest('hex');
      if (!expectedHash || expectedHash !== actualHash) {
        throw new AppError('Refresh token already rotated or revoked', 401, 'TOKEN_REUSE_DETECTED');
      }
      await this.redis.del(key);
    }

    return this.issueTokenPair(decoded.sub, decoded.role);
  }
}

export function requireAuth(authService: AuthService, allowedRoles?: UserRole[]) {
  return async (request: FastifyRequest, _reply: FastifyReply): Promise<void> => {
    const header = request.headers.authorization;
    if (!header || !header.startsWith('Bearer ')) {
      throw new AppError('Missing Bearer authorization token', 401, 'UNAUTHORIZED');
    }
    const token = header.slice(7).trim();
    const claims = authService.verifyAccessToken(token);
    if (allowedRoles && !allowedRoles.includes(claims.role)) {
      throw new AppError(
        `Role ${claims.role} does not have permission for this endpoint`,
        403,
        'FORBIDDEN',
      );
    }
    request.authUser = claims;
  };
}
