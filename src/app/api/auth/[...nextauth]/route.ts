import type { NextRequest } from 'next/server'
import { appHandlers, handlers } from '@/lib/auth'
import { isAppShell } from '@/lib/app-shell'

const pick = (request: NextRequest) => (isAppShell(request.headers.get('user-agent')) ? appHandlers : handlers)

export const GET = (request: NextRequest) => pick(request).GET(request)
export const POST = (request: NextRequest) => pick(request).POST(request)
