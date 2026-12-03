export type Role = 'admin' | 'developer' | 'viewer'

export interface UserPreferences {
  theme: 'light' | 'dark' | 'system'
  emailNotifications: boolean
}

export interface User {
  id: string
  name: string
  email: string
  role: Role
  preferences?: UserPreferences
}

export interface CreateUserInput {
  name: string
  email: string
  role?: Role
  preferences?: Partial<UserPreferences>
}

export interface UserStatsResponse {
  total: number
  byRole: Record<Role | string, number>
  generatedAt: string
}

