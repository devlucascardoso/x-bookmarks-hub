import test from 'node:test';
import assert from 'node:assert/strict';
import { esc, safeAvatarSrc, safeColor, safeHttpUrl } from '../ui/helpers.js';
import {
  extractTweetsFromGraphQL,
  normalizeImportedJson,
  parseHarObject,
  sanitizeBookmarkRecord
} from '../core/parser.js';

function makeGraphQLFixture() {
  return {
    data: {
      bookmark_timeline_v2: {
        timeline: {
          instructions: [
            {
              type: 'TimelineAddEntries',
              entries: [
                {
                  entryId: 'tweet-101',
                  content: {
                    itemContent: {
                      tweet_results: {
                        result: {
                          __typename: 'TweetWithVisibilityResults',
                          tweet: {
                            rest_id: '101',
                            core: {
                              user_results: {
                                result: {
                                  core: { screen_name: 'dev_alice', name: 'Alice Dev' },
                                  avatar: { image_url: 'https://pbs.twimg.com/profile_images/1/a.jpg' },
                                  is_blue_verified: true
                                }
                              }
                            },
                            details: {
                              created_at_ms: '1760000000000'
                            },
                            note_tweet: {
                              note_tweet_results: {
                                result: {
                                  text: 'Long deep dive on MV3 world:MAIN https://t.co/gh123 https://t.co/media99',
                                  entity_set: {
                                    urls: [
                                      {
                                        url: 'https://t.co/gh123',
                                        expanded_url: 'https://github.com/example/mv3-demo',
                                        display_url: 'github.com/example/mv3-demo'
                                      }
                                    ]
                                  }
                                }
                              }
                            },
                            media_entities2: [
                              {
                                type: 'video',
                                url: 'https://t.co/media99',
                                media_url_https: 'https://pbs.twimg.com/thumb.jpg',
                                video_info: {
                                  variants: [
                                    { content_type: 'application/x-mpegURL', url: 'https://video.twimg.com/a.m3u8' },
                                    { content_type: 'video/mp4', bitrate: 832000, url: 'https://video.twimg.com/low.mp4' },
                                    { content_type: 'video/mp4', bitrate: 2176000, url: 'https://video.twimg.com/hd.mp4' }
                                  ]
                                }
                              }
                            ],
                            legacy: { lang: 'en' },
                            counts: { favorite_count: 500, bookmark_count: 220, retweet_count: 45, reply_count: 12 },
                            views: { count: '42000' }
                          }
                        }
                      }
                    }
                  }
                },
                {
                  entryId: 'tweet-tombstone',
                  content: {
                    itemContent: {
                      tweet_results: {
                        result: { __typename: 'TweetTombstone' }
                      }
                    }
                  }
                },
                {
                  entryId: 'module-200',
                  content: {
                    items: [
                      {
                        item: {
                          itemContent: {
                            tweet_results: {
                              result: {
                                rest_id: '202',
                                core: {
                                  user_results: {
                                    result: {
                                      legacy: { screen_name: 'bob_ui', name: 'Bob UI' }
                                    }
                                  }
                                },
                                article: {
                                  article_results: {
                                    result: {
                                      title: 'Design Systems at Scale',
                                      preview_text: 'Practical tokens guide'
                                    }
                                  }
                                },
                                quoted_status_result: {
                                  result: {
                                    rest_id: '203',
                                    core: { user_results: { result: { legacy: { screen_name: 'quoted_dev', name: 'Quoted' } } } },
                                    legacy: {
                                      full_text: 'Check https://t.co/qgh',
                                      entities: {
                                        urls: [{ url: 'https://t.co/qgh', expanded_url: 'https://github.com/org/repo', display_url: 'github.com/org/repo' }]
                                      }
                                    }
                                  }
                                },
                                legacy: {
                                  full_text: 'Read my new article',
                                  created_at: 'Tue Oct 14 12:00:00 +0000 2025',
                                  lang: 'en',
                                  favorite_count: 88
                                }
                              }
                            }
                          }
                        }
                      }
                    ]
                  }
                }
              ]
            }
          ]
        }
      }
    }
  };
}

test('extractTweetsFromGraphQL handles note_tweet, visibility wrapper, tombstones, media bitrate, articles, and modules', () => {
  const tweets = extractTweetsFromGraphQL(makeGraphQLFixture());
  assert.equal(tweets.length, 2);

  const t1 = tweets[0];
  assert.equal(t1.id, '101');
  assert.equal(t1.author.handle, 'dev_alice');
  assert.equal(t1.is_note_tweet, true);
  assert.ok(t1.text.includes('https://github.com/example/mv3-demo'));
  assert.ok(!t1.text.includes('t.co/media99'));
  assert.equal(t1.media[0].video_url, 'https://video.twimg.com/hd.mp4');
  assert.equal(t1.flags.has_github, true);
  assert.equal(t1.flags.has_video, true);
  assert.equal(t1.metrics.views, 42000);

  const t2 = tweets[1];
  assert.equal(t2.id, '202');
  assert.equal(t2.article.title, 'Design Systems at Scale');
  assert.equal(t2.flags.has_x_article, true);
  assert.equal(t2.flags.has_quote, true);
  assert.equal(t2.flags.has_github, true); // inherited from quoted tweet
});

test('parseHarObject strips cookies/tokens, decodes base64 UTF-8, and deduplicates tweets', () => {
  const payloadStr = JSON.stringify(makeGraphQLFixture());
  const b64 = Buffer.from(payloadStr, 'utf8').toString('base64');

  const har = {
    log: {
      entries: [
        {
          request: {
            url: 'https://x.com/i/api/graphql/abc/Bookmarks?variables={}',
            headers: [
              { name: 'cookie', value: 'auth_token=SUPER_SECRET_TOKEN; ct0=CSRF123' },
              { name: 'authorization', value: 'Bearer SECRET_BEARER' }
            ]
          },
          response: {
            status: 200,
            content: { text: payloadStr }
          }
        },
        {
          request: {
            url: 'https://x.com/i/api/graphql/abc/BookmarkFolderTimeline',
            headers: [{ name: 'cookie', value: 'auth_token=ANOTHER_SECRET' }]
          },
          response: {
            status: 200,
            content: { text: b64, encoding: 'base64' }
          }
        },
        {
          request: { url: 'https://x.com/i/api/graphql/xyz/HomeTimeline' },
          response: { status: 200, content: { text: payloadStr } }
        }
      ]
    }
  };

  const { bookmarks, stats } = parseHarObject(har);
  assert.equal(bookmarks.length, 2);
  assert.equal(stats.duplicatesSkipped, 2);
  assert.equal(stats.matchedResponses, 2);

  const serialized = JSON.stringify(bookmarks);
  assert.ok(!serialized.includes('SUPER_SECRET_TOKEN'));
  assert.ok(!serialized.includes('SECRET_BEARER'));
  assert.ok(!serialized.includes('CSRF123'));
});

test('sanitizeBookmarkRecord rejects javascript: URLs and preserves safe https links', () => {
  const clean = sanitizeBookmarkRecord({
    id: '999',
    url: 'javascript:alert(1)',
    author: { handle: 'safe_user', name: 'Safe', avatar: 'javascript:alert(2)' },
    text: 'Hello',
    links: [
      { url: 'javascript:alert(3)', display: 'evil' },
      { url: 'https://github.com/test/repo', display: 'github.com/test/repo' }
    ],
    media: [{ type: 'photo', thumb: 'javascript:alert(4)' }]
  });

  assert.equal(clean.url, 'https://x.com/safe_user/status/999');
  assert.equal(clean.author.avatar, '');
  assert.equal(clean.links.length, 1);
  assert.equal(clean.links[0].domain, 'github.com');
  assert.equal(clean.media.length, 0);
});

test('normalizeImportedJson supports bundles, plain arrays, and legacy state.json', () => {
  const bundle = normalizeImportedJson({
    schema: 'x-bookmarks-hub',
    version: 1,
    bookmarks: [{ id: '1', text: 'hi', author: { handle: 'u' } }],
    state: { '1': { read: true, note: 'nice' } }
  });
  assert.equal(bundle.type, 'bundle');
  assert.equal(bundle.bookmarks.length, 1);
  assert.equal(bundle.state['1'].read, true);

  const legacyState = normalizeImportedJson({
    items: { '1': { favorite: true } }
  });
  assert.equal(legacyState.type, 'state_only');
  assert.equal(legacyState.state['1'].favorite, true);
});

test('UI security helpers block XSS, CSS color injection, and untrusted SVG data URIs', () => {
  assert.equal(esc('<img src=x onerror="alert(1)">'), '&lt;img src=x onerror=&quot;alert(1)&quot;&gt;');
  assert.equal(safeHttpUrl('javascript:alert(1)'), '');
  assert.equal(safeHttpUrl('https://github.com/devlucascardoso/x-bookmarks-hub'), 'https://github.com/devlucascardoso/x-bookmarks-hub');
  assert.equal(safeColor('#34d399'), '#34d399');
  assert.equal(safeColor('red; background-image: url(https://evil.test/x)'), '#60a5fa');
  assert.equal(safeAvatarSrc('data:image/svg+xml,<svg onload=alert(1)></svg>'), '');
  const sanitizedEvil = sanitizeBookmarkRecord({
    id: '999',
    text: 'hello',
    author: { handle: 'test', name: 'Test', avatar: 'data:image/svg+xml,<svg onload=alert(1)></svg>' }
  });
  assert.equal(sanitizedEvil.author.avatar, '');
  assert.equal(
    safeAvatarSrc('data:image/svg+xml,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20viewBox%3D%220%200%2064%2064%22%3E%3Crect%20width%3D%2264%22%20height%3D%2264%22%20rx%3D%2232%22%20fill%3D%22%232563eb%22%2F%3E%3Ctext%20x%3D%2250%25%22%20y%3D%2253%25%22%20dominant-baseline%3D%22middle%22%20text-anchor%3D%22middle%22%20fill%3D%22%23ffffff%22%20font-family%3D%22system-ui%2C-apple-system%2Csans-serif%22%20font-size%3D%2224%22%20font-weight%3D%22700%22%3EML%3C%2Ftext%3E%3C%2Fsvg%3E').startsWith('data:image/svg+xml,'),
    true
  );
});

test('extractTweetsFromGraphQL supports x-web search_by_raw_query.bookmarks_search_timeline', () => {
  const payload = {
    data: {
      search_by_raw_query: {
        bookmarks_search_timeline: {
          timeline: {
            instructions: [
              {
                entries: [
                  {
                    content: {
                      itemContent: {
                        tweet_results: {
                          result: {
                            rest_id: '42424242',
                            core: { user_results: { result: { legacy: { screen_name: 'searchdev', name: 'Search Dev' } } } },
                            legacy: { id_str: '42424242', full_text: 'Bookmark search hit', created_at: 'Fri Dec 25 12:00:00 +0000 2026' }
                          }
                        }
                      }
                    }
                  }
                ]
              }
            ]
          }
        }
      }
    }
  };
  const tweets = extractTweetsFromGraphQL(payload);
  assert.equal(tweets.length, 1);
  assert.equal(tweets[0].id, '42424242');
  assert.equal(tweets[0].author.handle, 'searchdev');
});
