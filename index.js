#!/usr/bin/env node

import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
} from '@modelcontextprotocol/sdk/types.js';
import * as cheerio from 'cheerio';

const BASE_URL = 'https://www.superpsx.com';

// Helper function to fetch and parse HTML
async function fetchHTML(url, options = {}) {
  try {
    const response = await fetch(url, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36',
        'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,image/webp,*/*;q=0.8',
        'Accept-Language': 'en-US,en;q=0.5',
        'Accept-Encoding': 'gzip, deflate, br',
        'Connection': 'keep-alive',
        'Upgrade-Insecure-Requests': '1',
        ...options.headers
      },
      ...options
    });
    if (!response.ok) {
      throw new Error(`HTTP error! status: ${response.status}`);
    }
    const html = await response.text();
    return cheerio.load(html);
  } catch (error) {
    throw new Error(`Failed to fetch ${url}: ${error.message}`);
  }
}

// Extract games from a category/search page
function extractGamesFromPage($) {
  const games = [];

  // Look for game article items - adjust selector based on actual HTML structure
  $('article, .post-item, .item, .penci-post-item').each((i, element) => {
    const $el = $(element);

    const title = $el.find('h2, h3, .post-title, .entry-title, .penci-post-title a').first().text().trim();
    const link = $el.find('a').first().attr('href');
    const image = $el.find('img').first().attr('src') || $el.find('img').first().attr('data-src');
    const excerpt = $el.find('.excerpt, .post-excerpt, p').first().text().trim();

    if (title && link) {
      games.push({
        title,
        link,
        image: image || null,
        excerpt: excerpt || null
      });
    }
  });

  return games;
}

// List PS4 games with pagination
async function listGames(page = 1) {
  const url = page === 1
    ? `${BASE_URL}/category/ps4/ps4-games-free/`
    : `${BASE_URL}/category/ps4/ps4-games-free/page/${page}/`;

  const $ = await fetchHTML(url);
  const games = extractGamesFromPage($);

  // Check if there's a next page
  const hasNextPage = $('.next, .pagenavi-item.next, a[class*="next"]').length > 0;

  return {
    games,
    currentPage: page,
    hasNextPage,
    totalPages: 120 // Based on your information
  };
}

// Search for PS4 games
async function searchGames(query) {
  const url = `${BASE_URL}/?s=ps4+${encodeURIComponent(query)}`;
  const $ = await fetchHTML(url);
  const games = extractGamesFromPage($);

  return {
    query,
    games,
    count: games.length
  };
}

// Get detailed information about a specific game
async function getGameDetails(gameUrl) {
  if (!gameUrl.startsWith('http')) {
    gameUrl = `${BASE_URL}${gameUrl}`;
  }

  const $ = await fetchHTML(gameUrl);

  // Extract game details
  const title = $('h1, .post-title, .entry-title').first().text().trim();
  const content = $('.post-content, .entry-content, .post-body, article').first();

  // Extract images
  const images = [];
  content.find('img').each((i, el) => {
    const src = $(el).attr('src') || $(el).attr('data-src');
    if (src) images.push(src);
  });

  // Extract all text content
  const description = content.text().trim();

  // Extract download button link
  const downloadLink = $('a[href*="/dll-"]').first().attr('href');

  // Extract specific game info if present (region, version, etc.)
  const info = {};
  content.find('strong, b').each((i, el) => {
    const text = $(el).text().trim();
    const nextText = $(el).parent().text().replace(text, '').trim();
    if (nextText) {
      info[text.replace(':', '')] = nextText;
    }
  });

  return {
    title,
    link: gameUrl,
    description,
    images,
    downloadPage: downloadLink || null,
    info
  };
}

// Get download links from a download page
async function getDownloadLinks(downloadPageUrl) {
  if (!downloadPageUrl.startsWith('http')) {
    downloadPageUrl = `${BASE_URL}${downloadPageUrl}`;
  }

  const $ = await fetchHTML(downloadPageUrl);

  const downloads = [];

  // Get the main content area
  const content = $('article, .post-content, .entry-content, .content, main').first();

  // Find all links that go to external download sites
  content.find('a[href*="akirabox"], a[href*="datafile"], a[href*="keeplinks"], a[href*="mediafire"]').each((i, el) => {
    const $el = $(el);
    const href = $el.attr('href');
    const linkText = $el.text().trim();

    // Get the preceding text to determine what type of download this is
    let type = 'Unknown';
    let description = '';

    // Look backwards to find the download type
    let parent = $el.parent();
    let attempts = 0;
    while (parent.length && attempts < 5) {
      const parentText = parent.contents().filter((i, node) => node === el[0] || node.type === 'text').map((i, node) => $(node).text()).get(0) || '';

      // Check if any text node before this element contains download type
      parent.contents().each((j, node) => {
        if (node === el[0]) return false; // stop at current element
        if (node.type === 'text') {
          const text = $(node).text().trim();
          if (text.match(/^(Game|Update|DLC|Language|Password|Version|Note|Firmware)/i)) {
            type = text.split('⇛')[0].trim();
          }
        }
      });

      parent = parent.parent();
      attempts++;
    }

    if (href && !href.includes('/login/')) {
      downloads.push({
        type: type || 'Download',
        source: linkText || 'External Link',
        url: href,
        directUrl: null // Will be filled by get_final_download_url if possible
      });
    }
  });

  // Alternative parsing: look for text patterns with ⇛ symbol
  const html = content.html();
  const lines = html.split(/<br\s*\/?>|\n/);

  for (const line of lines) {
    const $line = cheerio.load(line);
    const text = $line.text().trim();

    if (text.includes('⇛') && !text.includes('Login')) {
      const parts = text.split('⇛').map(p => p.trim());
      if (parts.length >= 2) {
        const type = parts[0].replace(/^(Game|Update|DLC|Language|Password|Version|Note|Firmware):?\s*/i, '$1: ');
        const sources = parts[1];

        // Find any links in this line
        const link = $line('a').first();
        if (link.length > 0) {
          const href = link.attr('href');
          if (href && !href.includes('/login/')) {
            // Check if we already have this download
            const exists = downloads.some(d => d.url === href);
            if (!exists) {
              downloads.push({
                type: type,
                source: link.text().trim() || sources,
                url: href,
                directUrl: null
              });
            }
          }
        }
      }
    }
  }

  // Remove duplicates and sort
  const uniqueDownloads = [];
  const seen = new Set();
  for (const dl of downloads) {
    const key = `${dl.type}-${dl.url}`;
    if (!seen.has(key)) {
      seen.add(key);
      uniqueDownloads.push(dl);
    }
  }

  return {
    downloadPage: downloadPageUrl,
    downloads: uniqueDownloads
  };
}

// Get the final download URL from AkiraBox
async function getFinalDownloadUrl(akiraUrl) {
  if (!akiraUrl.startsWith('http')) {
    return { url: akiraUrl, method: 'direct', found: true };
  }

  try {
    // First, try to follow redirects and get the final page
    const redirectResponse = await fetch(akiraUrl, {
      redirect: 'manual',
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36'
      }
    });

    let finalPageUrl = akiraUrl;
    if (redirectResponse.status >= 300 && redirectResponse.status < 400) {
      const location = redirectResponse.headers.get('Location');
      if (location) {
        finalPageUrl = location.startsWith('http') ? location : new URL(location, akiraUrl).href;
      }
    }

    // Check if we got a 403 or similar protection
    if (redirectResponse.status === 403) {
      return {
        url: finalPageUrl || akiraUrl,
        method: 'blocked',
        found: false,
        message: 'File host has anti-bot protection. Please visit the URL manually in a browser.',
        requiresManualAccess: true
      };
    }

    const $ = await fetchHTML(finalPageUrl);

    let finalUrl = null;
    let method = null;

    // Method 1: Look for the specific download button by ID
    const downloadButton = $('#download-button');
    if (downloadButton.length > 0) {
      finalUrl = downloadButton.attr('href');
      method = 'download-button-id';
    }

    // Method 2: Look for any link with /download/ in href (akirabox.to pattern)
    if (!finalUrl) {
      $('a[href*="/download/"]').each((i, el) => {
        const href = $(el).attr('href');
        if (href && href.includes('/download/')) {
          finalUrl = href;
          method = 'download-href-pattern';
          return false; // break
        }
      });
    }

    // Method 3: Look for buttons with download in text
    if (!finalUrl) {
      $('a, button').each((i, el) => {
        const $el = $(el);
        const text = $el.text().toLowerCase();
        const href = $el.attr('href');
        if ((text.includes('download') || text.includes('⬇')) && href && href !== '#' && !href.startsWith('javascript:')) {
          finalUrl = href;
          method = 'download-text';
          return false; // break
        }
      });
    }

    // Method 4: Look for common button classes with download
    if (!finalUrl) {
      $('.btn-download, .download-btn, .btn[download], a[download]').each((i, el) => {
        const href = $(el).attr('href');
        if (href) {
          finalUrl = href;
          method = 'download-class';
          return false; // break
        }
      });
    }

    // Method 5: Look for any link with .pkg extension
    if (!finalUrl) {
      $('a[href*=".pkg"]').each((i, el) => {
        const href = $(el).attr('href');
        if (href && href.includes('.pkg')) {
          finalUrl = href;
          method = 'pkg-extension';
          return false; // break
        }
      });
    }

    // Method 6: Look for data-url attributes (common in JS-driven downloads)
    if (!finalUrl) {
      $('[data-url], [data-download-url], [data-href]').each((i, el) => {
        const dataUrl = $(el).attr('data-url') || $(el).attr('data-download-url') || $(el).attr('data-href');
        if (dataUrl) {
          finalUrl = dataUrl;
          method = 'data-attribute';
          return false; // break
        }
      });
    }

    if (finalUrl) {
      // Handle relative URLs
      if (finalUrl.startsWith('/')) {
        const urlObj = new URL(finalPageUrl);
        finalUrl = `${urlObj.protocol}//${urlObj.host}${finalUrl}`;
      }
      // Decode HTML entities in URL
      finalUrl = finalUrl.replace(/&amp;/g, '&');
      return { url: finalUrl, method, pageUrl: finalPageUrl, found: true, requiresManualAccess: false };
    }

    return {
      url: finalPageUrl,
      method: 'fallback',
      pageUrl: finalPageUrl,
      found: false,
      message: 'No download link found on page',
      requiresManualAccess: true
    };
  } catch (error) {
    // Check if error is due to 403/bot protection
    if (error.message.includes('403') || error.message.includes('Forbidden')) {
      return {
        url: akiraUrl,
        method: 'blocked',
        found: false,
        error: error.message,
        message: 'File host has anti-bot protection. Please visit the URL manually in a browser.',
        requiresManualAccess: true
      };
    }
    return { url: akiraUrl, method: 'error', error: error.message, found: false, requiresManualAccess: true };
  }
}

// Create MCP server
const server = new Server(
  {
    name: 'ps4-pkg-mcp-server',
    version: '1.0.0',
  },
  {
    capabilities: {
      tools: {},
    },
  }
);

// List available tools
server.setRequestHandler(ListToolsRequestSchema, async () => {
  return {
    tools: [
      {
        name: 'list_games',
        description: 'List PS4 games available on superpsx.com with pagination',
        inputSchema: {
          type: 'object',
          properties: {
            page: {
              type: 'number',
              description: 'Page number to fetch (1-120)',
              default: 1,
              minimum: 1,
              maximum: 120
            }
          }
        }
      },
      {
        name: 'search_games',
        description: 'Search for PS4 games by title',
        inputSchema: {
          type: 'object',
          properties: {
            query: {
              type: 'string',
              description: 'Search query (e.g., "resident evil", "god of war")'
            }
          },
          required: ['query']
        }
      },
      {
        name: 'get_game_details',
        description: 'Get detailed information about a specific game including description, images, and download page link',
        inputSchema: {
          type: 'object',
          properties: {
            game_url: {
              type: 'string',
              description: 'URL of the game detail page (from list_games or search_games)'
            }
          },
          required: ['game_url']
        }
      },
      {
        name: 'get_download_links',
        description: 'Get download links from a game\'s download page. Returns links to external file hosts.',
        inputSchema: {
          type: 'object',
          properties: {
            download_page_url: {
              type: 'string',
              description: 'URL of the download page (from get_game_details)'
            }
          },
          required: ['download_page_url']
        }
      },
      {
        name: 'get_final_download_url',
        description: 'Get the final direct download URL from an AkiraBox or similar file host page. Returns the direct .pkg download link.',
        inputSchema: {
          type: 'object',
          properties: {
            file_host_url: {
              type: 'string',
              description: 'URL to the file host page (from get_download_links)'
            }
          },
          required: ['file_host_url']
        }
      }
    ]
  };
});

// Handle tool execution
server.setRequestHandler(CallToolRequestSchema, async (request) => {
  const { name, arguments: args } = request.params;

  try {
    switch (name) {
      case 'list_games': {
        const page = args.page || 1;
        const result = await listGames(page);
        return {
          content: [
            {
              type: 'text',
              text: JSON.stringify(result, null, 2)
            }
          ]
        };
      }

      case 'search_games': {
        const result = await searchGames(args.query);
        return {
          content: [
            {
              type: 'text',
              text: JSON.stringify(result, null, 2)
            }
          ]
        };
      }

      case 'get_game_details': {
        const result = await getGameDetails(args.game_url);
        return {
          content: [
            {
              type: 'text',
              text: JSON.stringify(result, null, 2)
            }
          ]
        };
      }

      case 'get_download_links': {
        const result = await getDownloadLinks(args.download_page_url);
        return {
          content: [
            {
              type: 'text',
              text: JSON.stringify(result, null, 2)
            }
          ]
        };
      }

      case 'get_final_download_url': {
        const result = await getFinalDownloadUrl(args.file_host_url);
        return {
          content: [
            {
              type: 'text',
              text: JSON.stringify(result, null, 2)
            }
          ]
        };
      }

      default:
        throw new Error(`Unknown tool: ${name}`);
    }
  } catch (error) {
    return {
      content: [
        {
          type: 'text',
          text: JSON.stringify({
            error: error.message
          }, null, 2)
        }
      ],
      isError: true
    };
  }
});

// Start server
async function main() {
  const transport = new StdioServerTransport();
  await server.connect(transport);
  console.error('PS4 PKG MCP Server running on stdio');
}

main().catch((error) => {
  console.error('Fatal error:', error);
  process.exit(1);
});
