export interface ChangelogRelease {
  gameVersion: string;
  entries: string[];
}

export interface ChangelogCatalog {
  version: 2;
  releases: ChangelogRelease[];
}
