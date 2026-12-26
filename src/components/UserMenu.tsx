import { avatarFor } from "@ebichu-cc/auth";
import { actions } from "astro:actions";
import { ChevronUp, LogIn, LogOut } from "lucide-react";
import { cn } from "cn";

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
} from "@/components/ui/sidebar";
import { buildLoginHref } from "@/lib/login";

async function logout() {
  try {
    await actions.auth.logout({});
  } finally {
    window.location.assign("/");
  }
}

type Variant = "header" | "sidebar";

function AvatarCircle({
  email,
  className,
}: {
  email: string;
  className?: string;
}) {
  const avatar = avatarFor(email);
  return (
    <span
      aria-hidden="true"
      className={cn(
        "flex shrink-0 items-center justify-center rounded-full text-sm font-semibold text-black/80 ring-1 ring-black/10",
        className,
      )}
      style={{ backgroundColor: avatar.bgColor }}
    >
      {avatar.initial}
    </span>
  );
}

/**
* Avatar that opens a dropdown with a logout action. Use `variant="sidebar"`
* for the sidebar footer and `variant="header"` for the mobile floating header.
*/
export function UserAvatarMenu({
  email,
  versionId = "local",
  variant = "header",
}: {
  email: string;
  versionId?: string;
  variant?: Variant;
}) {
  const menu = (
    <DropdownMenu>
      <DropdownMenuTrigger
      render={
        variant === "sidebar" ? (
          <SidebarMenuButton size="lg">
            <AvatarCircle email={email} className="size-8" />
            <span className="flex-1 truncate text-left text-sm font-medium">
              {email}
            </span>
            <ChevronUp className="ml-auto size-4" />
          </SidebarMenuButton>
        ) : (
          <button
            type="button"
            title={email}
            aria-label={`账户：${email}`}
            className="rounded-full outline-none ring-ring/50 focus-visible:ring-2"
          >
            <AvatarCircle email={email} className="size-9" />
          </button>
        )
      }
      />
      <DropdownMenuContent
        side={variant === "sidebar" ? "top" : "bottom"}
        align="end"
        className="min-w-56"
      >
        <DropdownMenuGroup>
          <DropdownMenuLabel className="truncate">{email}</DropdownMenuLabel>
        </DropdownMenuGroup>
        <DropdownMenuSeparator />
        <DropdownMenuGroup>
          <DropdownMenuLabel className="flex flex-col gap-0.5">
            <span className="text-xs font-normal text-muted-foreground">
              Cloudflare Version ID
            </span>
            <span className="font-mono text-xs break-all text-foreground">
              {versionId}
            </span>
          </DropdownMenuLabel>
        </DropdownMenuGroup>
        <DropdownMenuSeparator />
        <DropdownMenuGroup>
          <DropdownMenuItem variant="destructive" onClick={logout}>
            <LogOut />
            退出登录
          </DropdownMenuItem>
        </DropdownMenuGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );

  if (variant === "sidebar") {
    return (
      <SidebarMenu>
        <SidebarMenuItem>{menu}</SidebarMenuItem>
      </SidebarMenu>
    );
  }

  return menu;
}

export function LoginLink({
  variant = "header",
  returnTo,
}: {
  variant?: Variant;
  returnTo?: string;
}) {
  const href = buildLoginHref(returnTo);

  if (variant === "sidebar") {
    return (
      <SidebarMenu>
        <SidebarMenuItem>
          <SidebarMenuButton render={<a href={href} />} tooltip="登录">
            <LogIn />
            <span>Login</span>
          </SidebarMenuButton>
        </SidebarMenuItem>
      </SidebarMenu>
    );
  }

  return (
    <a
      href={href}
      className="inline-flex items-center gap-1.5 rounded-full border bg-background px-3 py-1.5 text-sm font-medium shadow-sm transition-colors hover:bg-muted"
    >
      <LogIn className="size-4" />
      Login
    </a>
  );
}
