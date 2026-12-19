import './globals.css';
import type { Metadata } from 'next';
export const metadata: Metadata = { title: 'Holiday Photo Raffle', description: 'Share a holiday photo and join the raffle.' };
export default function RootLayout({children}:{children:React.ReactNode}) { return <html lang="en"><body>{children}</body></html>; }
