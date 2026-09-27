import { loadAuthConfig } from '@pdd-profit/server/auth/config.js';
import { LoginForm } from './LoginForm.js';

export const dynamic = 'force-dynamic';

export default function LoginPage() {
  return <LoginForm wechat={loadAuthConfig().wechat.enabled} />;
}
