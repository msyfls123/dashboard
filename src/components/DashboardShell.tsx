import type { ReactNode } from "react";

import { AppSidebar, type NavLinkGroup } from "@/components/AppSidebar";
import { LoginLink, UserAvatarMenu } from "@/components/UserMenu";
import {
  SidebarInset,
  SidebarProvider,
  SidebarTrigger,
} from "@/components/ui/sidebar";
import { TooltipProvider } from "@/components/ui/tooltip";

interface DashboardShellProps {
  links: NavLinkGroup[];
  user?: { email: string } | null;
  returnTo?: string;
  versionId?: string;
  background?: ReactNode;
  children: ReactNode;
}

const isExternal = (url: string) => url.startsWith("http");

export function DashboardShell({
  links,
  user,
  returnTo,
  versionId,
  background,
  children,
}: DashboardShellProps) {
  return (
    <TooltipProvider>
      <SidebarProvider>
        <AppSidebar
          links={links}
          user={user}
          returnTo={returnTo}
          versionId={versionId}
        />
        <SidebarInset>
          {background ? (
            <div className="pointer-events-none absolute inset-0 z-0 overflow-hidden">
              {background}
            </div>
          ) : null}
          {/* Desktop: slim toolbar with the sidebar toggle. */}
          <div className="relative z-10 hidden h-12 shrink-0 items-center px-4 md:flex">
            <SidebarTrigger />
          </div>
          <div className="relative z-10 flex-1 px-4 py-6 md:px-8 md:py-15">
            {/* Mobile: no sidebar. Floating rounded header + link buttons. */}
            <div className="md:hidden">
              <header className="flex items-center justify-between rounded-2xl border bg-background/80 px-4 py-2 shadow-sm backdrop-blur">
                <a href="/" className="font-semibold">
                  ebichu ❤️
                </a>
                {user ? (
                  <UserAvatarMenu
                    email={user.email}
                    versionId={versionId}
                    variant="header"
                  />
                ) : (
                  <LoginLink variant="header" returnTo={returnTo} />
                )}
              </header>

              <nav className="mt-4 flex flex-wrap gap-2">
                {links.flatMap((group) => group.links).map((link) => (
                  <a
                    key={link.title}
                    href={link.url}
                    target={isExternal(link.url) ? "_blank" : undefined}
                    rel={isExternal(link.url) ? "noreferrer" : undefined}
                    className="inline-flex items-center rounded-md border bg-background px-3 py-1.5 text-sm shadow-sm transition-colors hover:bg-muted"
                  >
                    {link.title}
                  </a>
                ))}
              </nav>
            </div>

            {children}
          </div>
        </SidebarInset>
      </SidebarProvider>
    </TooltipProvider>
  );
}
