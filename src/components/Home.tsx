import { DashboardShell } from "@/components/DashboardShell";
import { Quote } from "@/components/Quote";
import type { NavLink } from "@/components/AppSidebar";

interface HomeProps {
  quote: string;
  links: NavLink[];
  user?: { email: string } | null;
  returnTo?: string;
  versionId?: string;
}

export function Home({ quote, links, user, returnTo, versionId }: HomeProps) {
  return (
    <DashboardShell
      links={links}
      user={user}
      returnTo={returnTo}
      versionId={versionId}
    >
      <section className="mt-8 md:mt-0">
        <Quote text={quote} />
      </section>
    </DashboardShell>
  );
}
