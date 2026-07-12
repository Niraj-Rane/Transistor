import { AdminNavbar }    from '@/components/admin/shared/AdminNavbar'
import { LogDrawer }      from '@/components/admin/shared/LogDrawer'
import { QueryProvider }  from '@/components/admin/shared/QueryProvider'
import { ToastContainer } from '@/components/admin/shared/Toast'
import { AuthGuard }      from '@/components/admin/shared/AuthGuard'
import { CopilotLauncher } from '@/components/admin/jarvis/copilot'

export default function AdminLayout({ children }: { children: React.ReactNode }) {
  return (
    <QueryProvider>
      <AuthGuard>
        <div className="min-h-screen bg-[#F2F5FA] overflow-x-hidden">
          <AdminNavbar />
          <LogDrawer />
          <ToastContainer />
          <main className="px-6 py-6">{children}</main>
          <CopilotLauncher />
        </div>
      </AuthGuard>
    </QueryProvider>
  )
}
