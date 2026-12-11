const configuredBase = (import.meta.env.VITE_API_BASE_URL || '').replace(/\/$/, '')

export const apiUrl = (path) =>
  `${configuredBase}${path.startsWith('/') ? path : `/${path}`}`
