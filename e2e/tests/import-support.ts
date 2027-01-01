// What a person would paste or upload into the import wizard. Not a test file.
// Everything is invented: names end in .home.example, addresses are 192.168.x.x.

export interface Sample {
  /** The button on the first step. */
  source: string
  /** A file name, for the samples that are uploaded instead of pasted. */
  file?: string
  content: string
  /** For Docker Compose: the host the containers run on. */
  host?: string
  /** The names found, in the order of the review list. */
  finds: string[]
  /** One address of the list, to check what is stored. */
  one: [name: string, url: string]
}

export const SAMPLES: Sample[] = [
  {
    source: 'List of addresses',
    content: [
      'Workshop Wiki, https://wiki.home.example',
      'Print Queue | http://192.168.1.40:631',
      'https://ledger.home.example/books',
    ].join('\n'),
    finds: ['Workshop Wiki', 'Print Queue', 'Ledger'],
    one: ['Print Queue', 'http://192.168.1.40:631'],
  },
  {
    source: 'CSV, JSON or YAML',
    file: 'services.csv',
    content: [
      'name,url,description,category,tags',
      'Seed Catalog,https://seeds.home.example,What was sown where,Garden,"plants,notes"',
      'Rain Gauge,http://192.168.1.61:8080,Litres per day,Garden,weather',
      'Tool Shed,https://tools.home.example,Who borrowed what,Workshop,',
    ].join('\n'),
    finds: ['Seed Catalog', 'Rain Gauge', 'Tool Shed'],
    one: ['Rain Gauge', 'http://192.168.1.61:8080'],
  },
  {
    source: 'DNS records',
    content: [
      'attic.home.example.     300  IN  A      192.168.1.71',
      'cellar.home.example.    300  IN  A      192.168.1.72',
      'pantry.home.example.    300  IN  CNAME  cellar.home.example.',
    ].join('\n'),
    finds: ['Attic', 'Cellar', 'Pantry'],
    one: ['Attic', 'https://attic.home.example'],
  },
  {
    source: 'Docker Compose',
    file: 'compose.yaml',
    host: 'shed.home.example',
    content: [
      'services:',
      '  greenhouse:',
      '    image: example/greenhouse:1',
      '    ports:',
      '      - "8123:80"',
      '  almanac:',
      '    image: example/almanac:2',
      '    ports:',
      '      - "9000:9000"',
      '    environment:',
      '      ADMIN_PASSWORD: not-a-real-password',
    ].join('\n'),
    finds: ['Greenhouse', 'Almanac'],
    one: ['Greenhouse', 'http://shed.home.example:8123'],
  },
  {
    source: 'Homepage config',
    file: 'services.yaml',
    content: [
      '- Workshop:',
      '    - Lathe Log:',
      '        href: https://lathe.home.example',
      '        description: Hours on the machine',
      '    - Paint Shelf:',
      '        href: http://192.168.1.80:3000',
      '- Cellar:',
      '    - Jam Ledger:',
      '        href: https://jam.home.example',
    ].join('\n'),
    finds: ['Lathe Log', 'Paint Shelf', 'Jam Ledger'],
    one: ['Paint Shelf', 'http://192.168.1.80:3000'],
  },
  {
    source: 'Browser bookmarks',
    file: 'bookmarks.html',
    content: [
      '<!DOCTYPE NETSCAPE-Bookmark-file-1>',
      '<TITLE>Bookmarks</TITLE>',
      '<DL><p>',
      '  <DT><H3>House</H3>',
      '  <DL><p>',
      '    <DT><A HREF="https://meter.home.example/">Meter Readings</A>',
      '    <DT><A HREF="http://192.168.1.90:8443/ui">Boiler Panel</A>',
      '  </DL><p>',
      '  <DT><A HREF="https://minutes.home.example/">Family Minutes</A>',
      '</DL><p>',
    ].join('\n'),
    finds: ['Meter Readings', 'Boiler Panel', 'Family Minutes'],
    one: ['Boiler Panel', 'http://192.168.1.90:8443/ui'],
  },
]

/**
 * A list with everything the review step has to tell apart: two new ones, one that is already in the
 * small layout, one that is in this list twice, and three links that are not safe, each for its own reason.
 */
export const MIXED = [
  'name,url',
  'Seed Catalog,https://seeds.home.example',
  'Films Again,https://films.home.example',
  'Seed Catalog Copy,https://seeds.home.example',
  'Run Script,javascript:alert(1)',
  'Local File,file:///etc/hosts',
  'With Sign-in,https://robin:hunter2@vault.home.example',
  'Rain Gauge,http://192.168.1.61:8080',
].join('\n')
