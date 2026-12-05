// JWT payload intentionally omits any global role.
// Roles are per-workspace in WorkspaceMembership and checked against current DB membership when needed.
export interface JwtPayload {
  sub: string;
  iat?: number;
  exp?: number;
}

export interface SafeUserProfile {
  id: string;
  email: string;
  username: string;
  displayName: string;
  avatarKey: string | null;
  bio: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface AuthResponse {
  accessToken: string;
  user: SafeUserProfile;
}
