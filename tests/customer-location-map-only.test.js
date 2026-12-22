const fs = require('node:fs');

describe('customer detail location action (map-only)', () => {
  const html = fs.readFileSync('views/customer-detail.html', 'utf8');

  it('renders one labelled location quick action', () => {
    expect(html).toMatch(/id="btnShareLocation"/);
    expect(html).toMatch(/>Xem vị trí<\/span>/);
    expect(html).toMatch(/class="cd-quick-btn cd-quick-btn-zalo" id="btnShareLocation"/);
    expect(html).not.toMatch(/btnShareLocationHero/);
    expect(html).not.toMatch(/cd-hero-btn-location/);
  });

  it('opens a Google Maps link from the saved GPS without auto-sending to Zalo', () => {
    expect(html).toMatch(/function shareLocationZalo/);
    expect(html).toMatch(/google\.com\/maps\/search\/\?api=1&query=/);
    expect(html).toMatch(/window\.open\(mapUrl, '_blank', 'noopener,noreferrer'\)/);
    expect(html).not.toMatch(/fetch\([\s\S]{0,300}share-location-zalo/);
    expect(html).not.toMatch(/enqueueJob\([\s\S]{0,300}location_share/);
    expect(html).not.toMatch(/shareLocationZalo[\s\S]{0,600}share-location-zalo/);
    expect(html).not.toMatch(/fetch\([\s\S]{0,300}share-location-zalo/);
    expect(html).not.toMatch(/enqueueJob\([\s\S]{0,300}location_share/);
  });

  it('keeps a single edit action in the topbar', () => {
    expect(html).toMatch(/class="btn btn-ghost text-sm" style="padding:6px 8px;" title="Sửa"/);
    expect(html).not.toMatch(/class="cd-hero-btn cd-hero-btn-edit"/);
    expect(html).not.toMatch(/cd-hero-btn-edit/);
  });
});
