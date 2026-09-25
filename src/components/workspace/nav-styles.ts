// Shared by AppSidebar and the standalone entity workspace so both sidebars read as one system.
// Modernist nav row: flush-left 13px/600 label, 3px accent left rule + lifted surface when active.
export const NAV_ITEM_CLASS =
  "h-auto min-h-9 rounded-none border-l-[3px] border-transparent px-[15px] py-2 text-[13px] font-semibold text-muted-foreground transition-colors hover:bg-sidebar-accent hover:text-sidebar-foreground group-data-[collapsible=icon]:border-l-0";
export const NAV_ACTIVE_CLASS = "border-primary bg-sidebar-active text-sidebar-primary hover:bg-sidebar-active hover:text-sidebar-primary";
export const GROUP_LABEL_CLASS = "px-[18px] pt-4 pb-1 text-[10px] font-bold uppercase tracking-[0.12em] text-sidebar-muted";
