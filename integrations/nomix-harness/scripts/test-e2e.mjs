import { accessToken } from './live-instance.mjs'

process.env.PROFILE_SMOKE_SERVICE_TOKEN = accessToken
process.env.PROFILE_RAGFLOW_LIVE = '1'
await import('./verify-package.mjs')
