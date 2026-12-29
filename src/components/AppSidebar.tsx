import { useIsMobile } from "@/components/hooks/use-mobile";
import { LoginLink, UserAvatarMenu } from "@/components/UserMenu";
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupContent,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarRail,
  useSidebar,
} from "@/components/ui/sidebar";

export interface NavLink {
  title: string;
  url: string;
}

export interface NavLinkGroup {
  label: string;
  links: NavLink[];
}

interface AppSidebarProps {
  links: NavLinkGroup[];
  user?: { email: string } | null;
  returnTo?: string;
  versionId?: string;
}

const isExternal = (url: string) => url.startsWith("http");

export function AppSidebar({
  links,
  user,
  returnTo,
  versionId,
}: AppSidebarProps) {
  // The sidebar is desktop-only; mobile uses the floating header instead.
  const isMobile = useIsMobile();
  const { state } = useSidebar();
  if (isMobile) return null;

  const collapsed = state === "collapsed";

  return (
    <Sidebar collapsible="icon">
      <SidebarHeader>
        <a
          href="/"
          title="ebichu"
          className={
            collapsed
              ? "flex h-12 items-center justify-center font-semibold"
              : "flex h-12 items-center gap-2 px-2 font-semibold"
          }
        >
          {collapsed ? (
            <span className="text-base">❤️</span>
          ) : (
            <span className="truncate text-base">ebichu ❤️</span>
          )}
        </a>
      </SidebarHeader>

      <SidebarContent>
        {links.map((group) => (
          <SidebarGroup key={group.label}>
            <SidebarGroupLabel>{group.label}</SidebarGroupLabel>
            <SidebarGroupContent>
              <SidebarMenu>
                {group.links.map((link) => (
                  <SidebarMenuItem key={link.title}>
                    <SidebarMenuButton
                      render={
                        <a
                          href={link.url}
                          target={isExternal(link.url) ? "_blank" : undefined}
                          rel={isExternal(link.url) ? "noreferrer" : undefined}
                        />
                      }
                      tooltip={link.title}
                    >
                      <span>{link.title}</span>
                    </SidebarMenuButton>
                  </SidebarMenuItem>
                ))}
              </SidebarMenu>
            </SidebarGroupContent>
          </SidebarGroup>
        ))}
      </SidebarContent>

      <SidebarFooter>
        {user ? (
          <UserAvatarMenu
            email={user.email}
            versionId={versionId}
            variant="sidebar"
          />
        ) : (
          <LoginLink variant="sidebar" returnTo={returnTo} />
        )}
      </SidebarFooter>

      <SidebarRail />
    </Sidebar>
  );
}
