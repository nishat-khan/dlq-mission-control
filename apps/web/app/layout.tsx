import type { Metadata } from 'next';
import Link from 'next/link';
import './globals.css';

export const metadata: Metadata = {
  title: 'DLQ Mission Control',
  description: 'Control plane for SQS dead-letter queue health',
};

const API_URL = process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:4000';

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body className="min-h-screen bg-zinc-950 text-zinc-100 antialiased">
        <header className="border-b border-white/10 bg-zinc-900/60">
          <nav className="mx-auto flex max-w-6xl items-center gap-6 px-6 py-3">
            <Link href="/" className="flex items-center gap-2 font-semibold tracking-tight">
              <span aria-hidden>☠️</span> DLQ Mission Control
            </Link>
            <div className="flex gap-4 text-sm text-zinc-400">
              <Link href="/" className="hover:text-zinc-100">
                Queues
              </Link>
              <Link href="/quarantine" className="hover:text-zinc-100">
                Quarantine
              </Link>
              <Link href="/agent" className="hover:text-zinc-100">
                Agent
              </Link>
              <Link href="/ops" className="hover:text-zinc-100">
                Ops
              </Link>
              <a href={`${API_URL}/docs`} target="_blank" rel="noreferrer" className="hover:text-zinc-100">
                API docs ↗
              </a>
            </div>
          </nav>
        </header>
        <main className="mx-auto max-w-6xl px-6 py-6">{children}</main>
      </body>
    </html>
  );
}
