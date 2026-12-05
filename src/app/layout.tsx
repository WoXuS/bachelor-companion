import type {Metadata} from 'next'
import {Inter} from 'next/font/google'
import './globals.css'
import {QueryProvider} from '@/providers/query'
import React from "react";
import {Toaster} from "sonner";
import {NavigationBar} from "@/components/ui/NavigationBar";
import RealtimeToasts from "@/components/realtime/RealtimeToasts";
import {DemoBanner} from "@/components/demo/DemoBanner";

const inter = Inter({
    subsets: ['latin'],
    variable: '--font-inter',
})

export const metadata: Metadata = {
    title: {default: 'Bachelor Companion', template: '%s · Bachelor Companion'},
    description: 'Aplikacja na kawalerski',
}

export default function RootLayout({children,}: { children: React.ReactNode }) {

    return (
        <html lang="pl">
        <body
            className={`${inter.variable} antialiased bg-[#1f1f1f] dark`}
        >
        <QueryProvider>
            {children}
            <NavigationBar/>
            <DemoBanner/>
        </QueryProvider>
        <RealtimeToasts />
        <Toaster/>
        </body>
        </html>
    )
}
