'use client'

import { signOut } from 'next-auth/react'
import { Button } from '@/components/ui/button'

/**
 * 로그아웃 버튼
 *
 * NextAuth v5 의 client signOut 을 쓴다.
 * 세션 쿠키를 지운 뒤 홈으로 보낸다.
 */
export default function SignOutButton() {
  return (
    <Button variant="text" onClick={() => signOut({ callbackUrl: '/' })} className="-ml-2">
      로그아웃
    </Button>
  )
}
