import { avatarFor } from "@ebichu-cc/auth";

export function RoomAvatar({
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
      className={`flex shrink-0 items-center justify-center rounded-full text-xs font-semibold text-black/80 ring-1 ring-black/10 ${className ?? ""}`}
      style={{ backgroundColor: avatar.bgColor }}
    >
      {avatar.initial}
    </span>
  );
}
