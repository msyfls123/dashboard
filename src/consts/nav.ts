import type { NavLinkGroup } from "@/components/AppSidebar";

export const NAV_LINKS: NavLinkGroup[] = [
  {
    label: "Navigation",
    links: [
      {
        title: "Bucket",
        url: "/bucket",
      },
      {
        title: "Charging Spot",
        url: "/parking/charging",
      },
      {
        title: "Health",
        url: "/health",
      },
      {
        title: "Room",
        url: "/room",
      },
    ],
  },
  {
    label: "External",
    links: [
      {
        title: "COS",
        url: "https://cos.ebichu.cc",
      },
      {
        title: "Editor",
        url: "https://editor.ebichu.cc",
      },
      {
        title: "Flow",
        url: "https://flow.ebichu.cc",
      },
    ],
  },
];
