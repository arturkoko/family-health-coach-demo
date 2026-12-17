import type { Metadata, Viewport } from 'next'
import '@fontsource-variable/manrope'
import './styles.css'

export const metadata: Metadata = {
  title: 'Family Health Coach', description: 'Ernährung, Training und Gewohnheiten für zwei.',
  icons: { icon: '/icon.svg' }, robots: { index: false, follow: false },
  appleWebApp: { capable: true, statusBarStyle: 'default' },
}
export const viewport: Viewport = { themeColor: '#f2f5ef', viewportFit: 'cover' }

export default function Layout({ children }: Readonly<{ children: React.ReactNode }>) {
  return <html lang="de"><body>{children}</body></html>
}
