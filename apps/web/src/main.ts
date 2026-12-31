/**
 * Web application entry: thin bootstrap over the shell library. Everything —
 * module-table seeding, the boot page, and the UI-renderer handoff — lives
 * in @phoenix-ai/dsh-client-web; this file only finds the mount point.
 */
import { AppWebEntry } from '@phoenix-ai/dsh-client-web'
import { startDesktopWindowPresence } from './desktop-window-presence.ts'

const el = document.getElementById('root')
if (el === null) throw new Error('web app: missing #root')
void startDesktopWindowPresence(el).then((ownsWindow) => { if (ownsWindow) void new AppWebEntry(el).run() })
