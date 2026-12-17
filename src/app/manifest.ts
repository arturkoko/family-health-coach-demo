import type { MetadataRoute } from 'next'

export default function manifest(): MetadataRoute.Manifest {
  return {
    name: 'Family Health Coach', short_name: 'Family Coach', start_url: '/', display: 'standalone', lang: 'de',
    background_color: '#f2f5ef', theme_color: '#204839',
    icons: [{ src: '/icon.svg', sizes: 'any', type: 'image/svg+xml', purpose: 'any' }],
  }
}
