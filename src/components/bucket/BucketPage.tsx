import type { NavLinkGroup } from "@/components/AppSidebar";
import { DashboardShell } from "@/components/DashboardShell";
import { BucketDirectoriesProvider } from "@/components/bucket/directories-context";
import { BucketUploadsProvider } from "@/components/bucket/uploads-context";
import { BucketList } from "@/components/bucket/BucketList";
import { GridBackground } from "@/components/bucket/GridBackground";
import { MultipartUpload } from "@/components/bucket/MultipartUpload";

interface BucketPageProps {
  links: NavLinkGroup[];
  user?: { email: string } | null;
  returnTo?: string;
  versionId?: string;
}

export function BucketPage({
  links,
  user,
  returnTo,
  versionId,
}: BucketPageProps) {
  return (
    <DashboardShell
      links={links}
      user={user}
      returnTo={returnTo}
      versionId={versionId}
      background={<GridBackground />}
    >
      <section className="mt-8 space-y-8 md:mt-0">
        <h1 className="text-2xl font-semibold">Bucket</h1>
        <BucketDirectoriesProvider>
          <BucketUploadsProvider>
            <MultipartUpload />
            <BucketList />
          </BucketUploadsProvider>
        </BucketDirectoriesProvider>
      </section>
    </DashboardShell>
  );
}
