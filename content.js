// Content script for text rewriting and summarization
let originalTexts = new Map();
let isRewritten = false;

// Listen for messages from popup
chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
    if (request.action === 'rewritePage') {
        rewritePageContent(request.apiKey, request.targetLevel)
            .then(result => sendResponse(result))
            .catch(error => sendResponse({ success: false, error: error.message }));
        return true;
    }
    
    if (request.action === 'summarizePage') {
        summarizePageContent(request.apiKey, request.targetLevel)
            .then(result => sendResponse(result))
            .catch(error => sendResponse({ success: false, error: error.message }));
        return true;
    }
    
    if (request.action === 'resetPage') {
        resetPageContent();
        sendResponse({ success: true });
    }
    
    if (request.action === 'updateProgress') {
        sendResponse({ success: true });
    }
});

// ========== REWRITE PAGE FUNCTIONALITY ==========

// Main function to rewrite page content
async function rewritePageContent(apiKey, targetLevel) {
    try {
        // Store original texts if not already stored
        if (!isRewritten) {
            storeOriginalTexts();
        }
        
        // Send initial progress
        chrome.runtime.sendMessage({ action: 'progressUpdate', progress: 10 });
        
        // Process each text element in parallel batches
        await rewriteTextElementsParallel(targetLevel, apiKey);
        
        isRewritten = true;
        
        // Send completion progress
        chrome.runtime.sendMessage({ action: 'progressUpdate', progress: 100 });
        
        return { success: true, elementsRewritten: originalTexts.size };
        
    } catch (error) {
        console.error('Content rewriting error:', error);
        return { success: false, error: error.message };
    }
}

// Parallel processing with 10 concurrent threads
async function rewriteTextElementsParallel(targetLevel, apiKey) {
    const totalElements = originalTexts.size;
    const batchSize = 10;
    let processedElements = 0;
    
    const elementsArray = Array.from(originalTexts.entries());
    
    for (let i = 0; i < elementsArray.length; i += batchSize) {
        const batch = elementsArray.slice(i, i + batchSize);
        
        // Create promises for all elements in current batch
        const batchPromises = batch.map(async ([index, item]) => {
            const originalText = item.originalText;
            
            if (originalText.trim().length > 0) { // Process even very short texts
                try {
                    const rewrittenText = await rewriteTextWithOpenAI(originalText, targetLevel, apiKey, item.tagName);
                    
                    processedElements++;
                    const progress = 10 + Math.floor((processedElements / totalElements) * 80);
                    chrome.runtime.sendMessage({ action: 'progressUpdate', progress: progress });
                    
                    return { index, item, rewrittenText, success: true };
                } catch (error) {
                    console.error(`Error rewriting element ${index}:`, error);
                    return { index, item, rewrittenText: originalText, success: false };
                }
            } else {
                processedElements++;
                return { index, item, rewrittenText: originalText, success: true };
            }
        });
        
        // Wait for all promises in current batch to complete
        const batchResults = await Promise.allSettled(batchPromises);
        
        // Apply all successful rewrites from this batch
        batchResults.forEach(result => {
            if (result.status === 'fulfilled' && result.value.success) {
                const { index, item, rewrittenText } = result.value;
                replaceElementTextContent(item.element, rewrittenText);
            }
        });
        
        // Small delay between batches
        if (i + batchSize < elementsArray.length) {
            await new Promise(resolve => setTimeout(resolve, 100));
        }
    }
}

// Store original text content - COMPREHENSIVE element selection
function storeOriginalTexts() {
    originalTexts.clear();
    
    // Select ALL text-containing elements on the page
    const textElements = document.querySelectorAll(`
        *:not(script):not(style):not(noscript):not(iframe):not(svg):not(path):not(code):not(pre)
    `);
    
    let index = 0;
    
    textElements.forEach((element) => {
        const tagName = element.tagName.toLowerCase();
        const textContent = element.textContent || '';
        const childElements = element.children;
        
        // Only process elements that have text content and are visible
        if (textContent.trim().length > 0 && 
            isVisible(element) &&
            !isInExcludedContainer(element) &&
            hasSubstantialText(element)) {
            
            // Skip elements that are entirely composed of other elements we'll process
            if (shouldSkipDueToChildren(element)) {
                return;
            }
            
            // Store comprehensive element information
            const computedStyle = window.getComputedStyle(element);
            const formatting = {
                fontSize: computedStyle.fontSize,
                fontFamily: computedStyle.fontFamily,
                fontWeight: computedStyle.fontWeight,
                color: computedStyle.color,
                lineHeight: computedStyle.lineHeight,
                textAlign: computedStyle.textAlign,
                margin: computedStyle.margin,
                padding: computedStyle.padding,
                tagName: tagName
            };
            
            originalTexts.set(index, {
                element: element,
                originalText: textContent,
                originalHTML: element.innerHTML,
                formatting: formatting,
                tagName: tagName
            });
            index++;
        }
    });
    
    console.log(`Stored ${originalTexts.size} text elements for comprehensive rewriting`);
}

// Check if element has substantial text content
function hasSubstantialText(element) {
    const text = element.textContent || '';
    const childTextNodes = getTextNodes(element);
    
    // Count direct text nodes (not in children)
    let directTextLength = 0;
    for (let node of childTextNodes) {
        if (node.parentNode === element && node.textContent.trim().length > 0) {
            directTextLength += node.textContent.trim().length;
        }
    }
    
    // Process elements with direct text or very short standalone elements
    return directTextLength > 0 || 
           (text.trim().length > 0 && element.children.length === 0) ||
           isImportantElement(element);
}

// Check if element is important enough to process regardless
function isImportantElement(element) {
    const tagName = element.tagName.toLowerCase();
    const importantTags = ['h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'p', 'li', 'td', 'th', 'label', 'caption', 'figcaption'];
    return importantTags.includes(tagName);
}

// Skip elements that are containers for other processable elements
function shouldSkipDueToChildren(element) {
    const children = element.children;
    if (children.length === 0) return false;
    
    let hasProcessableChildren = false;
    let childTextLength = 0;
    let directTextLength = 0;
    
    // Check text nodes directly in this element
    const textNodes = getTextNodes(element);
    textNodes.forEach(node => {
        if (node.parentNode === element) {
            directTextLength += node.textContent.trim().length;
        }
    });
    
    // Check if children are processable
    for (let child of children) {
        const childText = child.textContent || '';
        if (childText.trim().length > 0 && isVisible(child) && !isInExcludedContainer(child)) {
            hasProcessableChildren = true;
            childTextLength += childText.trim().length;
        }
    }
    
    // Skip if children have more substantial text than this element
    return hasProcessableChildren && childTextLength > directTextLength * 2;
}

// Check if element is in excluded container
function isInExcludedContainer(element) {
    const excludedContainers = [
        'script', 'style', 'noscript', 'iframe', 'code', 'pre', 
        'svg', 'canvas', 'video', 'audio', 'object', 'embed'
    ];
    
    for (let container of excludedContainers) {
        if (element.closest(container)) {
            return true;
        }
    }
    
    return false;
}

// Replace element text content - comprehensive handling
function replaceElementTextContent(element, newText) {
    const tagName = element.tagName.toLowerCase();
    
    try {
        // For simple elements, use textContent
        if (element.children.length === 0 || 
            tagName === 'title' || 
            tagName === 'h1' || tagName === 'h2' || tagName === 'h3' ||
            tagName === 'h4' || tagName === 'h5' || tagName === 'h6') {
            element.textContent = newText;
        } else {
            // For complex elements, replace text nodes but preserve structure
            const textNodes = getTextNodes(element);
            let replaced = false;
            
            textNodes.forEach(node => {
                if (node.parentNode === element && node.textContent.trim().length > 0) {
                    node.textContent = newText;
                    replaced = true;
                }
            });
            
            // If no text nodes were replaced, use innerHTML as fallback
            if (!replaced) {
                element.innerHTML = newText;
            }
        }
        
        // Visual feedback
        element.style.transition = 'opacity 0.3s ease';
        element.style.opacity = '0.8';
        setTimeout(() => {
            element.style.opacity = '1';
        }, 50);
        
    } catch (error) {
        console.error('Error replacing text content:', error);
        // Fallback: simple text replacement
        element.textContent = newText;
    }
}

// Get temperature based on CEFR level - DRAMATICALLY increased for C2
function getTemperatureForLevel(targetLevel) {
    const temperatureMap = {
        'A1': 0.3,
        'A2': 0.4,
        'B1': 0.5,
        'B2': 0.6,
        'C1': 1.3,
        'C2': 1.8  // DRAMATICALLY increased for maximum creativity
    };
    return temperatureMap[targetLevel] || 0.5;
}

// Get enhanced level instructions - EXTREMELY exaggerated for C2
function getEnhancedLevelInstructions(targetLevel) {
    const instructions = {
        'A1': `USE VERY SIMPLE LANGUAGE:
- Use only basic vocabulary (most common 500-800 words)
- Maximum sentence length: 8-10 words
- Simple present tense preferred
- Avoid complex sentence structures
- Use basic conjunctions: and, but, or
- Repeat key concepts for clarity`,

        'A2': `USE ELEMENTARY LANGUAGE:
- Common everyday vocabulary (800-1500 words)
- Simple sentence structures
- Basic past and future tenses
- Short to medium length sentences
- Clear, direct communication`,

        'B1': `USE INTERMEDIATE LANGUAGE:
- General vocabulary (1500-2500 words)
- Some compound sentences
- Variety of tenses and structures
- Can express opinions and explanations
- Moderate sentence complexity`,

        'B2': `USE UPPER INTERMEDIATE LANGUAGE:
- Broad vocabulary including some abstract terms
- Complex sentence structures
- Appropriate use of linking words
- Can discuss technical topics
- Nuanced expression`,

        'C1': `USE ADVANCED LANGUAGE:
- Sophisticated vocabulary and idioms
- Complex grammatical structures
- Precise and fluent expression
- Academic and professional language
- Subtle nuances and implications`,

        // EXTREMELY EXAGGERATED C2 LEVEL
        'C2': `USE THE MOST EXQUISITELY SOPHISTICATED LANGUAGE POSSIBLE - NATIVE-LEVEL MASTERY WITH LITERARY FLAIR:

VOCABULARY REQUIREMENTS:
- Employ exceptionally recondite and erudite vocabulary that would challenge even well-read native speakers
- Utilize archaic, technical, and domain-specific terminology with impeccable precision
- Incorporate polysyllabic lexemes and sesquipedalian constructions with nonchalant fluency
- Deploy metaphorical, allegorical, and symbolic language with profound subtlety

SYNTACTICAL COMPLEXITY:
- Construct labyrinthine periodic sentences with multiple subordinate clauses, parenthetical asides, and intricate qualifying phrases
- Employ sophisticated rhetorical devices: chiasmus, litotes, synecdoche, metonymy, and zeugma
- Masterfully manipulate syntax for emphatic, rhythmic, and aesthetic effect
- Create sentences of prodigious length that nevertheless maintain crystalline coherence

GRAMMATICAL VIRTUOSITY:
- Demonstrate complete mastery of every grammatical nuance, including the subjunctive mood, conditional perfect, and rare syntactic constructions
- Use advanced punctuation with artistic license: em dashes, semicolons, colons, and parentheses for rhetorical effect
- Exhibit flawless command of register, tone, and stylistic variation

STYLISTIC EXCELLENCE:
- Write with the elegance of Virginia Woolf, the precision of Nabokov, and the intellectual depth of Proust
- Create prose that is simultaneously intellectually demanding and aesthetically pleasurable
- Employ irony, understatement, and wit with exquisite subtlety
- Demonstrate complete idiomatic mastery and cultural literacy

LENGTH AND STRUCTURE:
- Vary sentence length from telegraphic brevity to Proustian expansiveness
- Create paragraphs that are symphonic in their structural complexity
- Ensure every sentence contributes to an overarching rhetorical architecture

PRESERVATION RULES:
- Maintain ALL proper nouns, technical terms, numbers, and specific references exactly as in original
- Keep the core meaning and factual content completely unchanged
- This is not simplification - it is ELEVATION to the highest conceivable level of English expression`
    };
    return instructions[targetLevel] || 'Use appropriate language for the specified level.';
}

// Enhanced text rewriting with comprehensive coverage
async function rewriteTextWithOpenAI(text, targetLevel, apiKey, tagName = '') {
    const cleanText = text.trim().replace(/\s+/g, ' ').substring(0, 2000);
    
    const temperature = getTemperatureForLevel(targetLevel);
    const levelInstructions = getEnhancedLevelInstructions(targetLevel);
    
    // Special handling for C2 with extreme exaggeration
    let prompt;
    if (targetLevel === 'C2') {
        prompt = `TRANSFORM this text into the ULTIMATE expression of C2 English mastery - make it EXTRAVAGANTLY sophisticated and intellectually formidable:

${levelInstructions}

ORIGINAL TEXT: "${cleanText}"

CRITICAL PRESERVATION RULES:
- Keep ALL proper names, dates, locations, numbers, technical terms EXACTLY as shown
- Maintain the factual content and core meaning perfectly
- This is about ELEVATING the language to its most sublime form, not changing facts

ELEVATED C2 REWRITING:`;
    } else {
        prompt = `Rewrite the following text to match the specified English difficulty level.
        
${levelInstructions}

CRITICAL RULES:
- Maintain standard capitalization throughout
- Do NOT mention English levels or difficulty in the text
- PRESERVE EXACTLY: Proper names, dates, times, locations, numbers, technical terms
- Keep the same meaning and context
- Use natural, flowing language without meta-commentary about difficulty

Text: "${cleanText}"
Rewritten:`;
    }

    try {
        const response = await fetch('https://api.openai.com/v1/chat/completions', {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'Authorization': `Bearer ${apiKey}`
            },
            body: JSON.stringify({
                model: 'gpt-4', // Using GPT-4 for better C2 performance
                messages: [
                    {
                        role: 'system',
                        content: targetLevel === 'C2' ? 
                            `You are a master literary stylist and linguistic virtuoso. Your task is to transform text into the most sophisticated, intellectually formidable C2-level English imaginable. Create prose that would impress university professors and literary critics. Use extravagant vocabulary, complex syntax, and profound stylistic elegance while preserving all factual content.` :
                            `You rewrite text to match specific English difficulty levels while keeping the output natural. Do not mention difficulty levels or use meta-commentary about the language level.`
                    },
                    {
                        role: 'user',
                        content: prompt
                    }
                ],
                max_tokens: Math.min(3000, cleanText.length * 3),
                temperature: temperature,
                top_p: 0.9,
                frequency_penalty: targetLevel === 'C2' ? 0.6 : 0.1,
                presence_penalty: targetLevel === 'C2' ? 0.6 : 0.1
            })
        });
        
        if (!response.ok) {
            const errorData = await response.json();
            throw new Error(`API Error: ${errorData.error?.message || 'Unknown error'}`);
        }
        
        const data = await response.json();
        let rewrittenText = data.choices[0].message.content.trim();
        
        // For non-C2 levels, remove any level mentions
        if (targetLevel !== 'C2') {
            rewrittenText = removeLevelMentions(rewrittenText);
        }
        
        if (!rewrittenText) {
            throw new Error('OpenAI returned empty response');
        }
        
        return rewrittenText;
        
    } catch (error) {
        console.error('OpenAI API Error:', error);
        // Fallback to GPT-3.5 if GPT-4 fails
        if (error.message.includes('GPT-4')) {
            return rewriteTextWithGPT35(text, targetLevel, apiKey);
        }
        return text;
    }
}

// Fallback to GPT-3.5
async function rewriteTextWithGPT35(text, targetLevel, apiKey) {
    const cleanText = text.trim().replace(/\s+/g, ' ').substring(0, 2000);
    const temperature = getTemperatureForLevel(targetLevel);
    const levelInstructions = getEnhancedLevelInstructions(targetLevel);
    
    const prompt = `Rewrite this text to ${targetLevel} level English:

${levelInstructions}

Original: "${cleanText}"
Rewritten:`;

    try {
        const response = await fetch('https://api.openai.com/v1/chat/completions', {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'Authorization': `Bearer ${apiKey}`
            },
            body: JSON.stringify({
                model: 'gpt-3.5-turbo',
                messages: [
                    {
                        role: 'system',
                        content: 'You rewrite text to match specific English difficulty levels.'
                    },
                    {
                        role: 'user',
                        content: prompt
                    }
                ],
                max_tokens: 2500,
                temperature: temperature,
                top_p: 0.9
            })
        });
        
        if (!response.ok) throw new Error('API request failed');
        
        const data = await response.json();
        let rewrittenText = data.choices[0].message.content.trim();
        
        if (targetLevel !== 'C2') {
            rewrittenText = removeLevelMentions(rewrittenText);
        }
        
        return rewrittenText || text;
        
    } catch (error) {
        console.error('GPT-3.5 Fallback Error:', error);
        return text;
    }
}

// Remove any level mentions from the text
function removeLevelMentions(text) {
    const levelPatterns = [
        /CEFR\s*(level\s*)?[A-C][12]/gi,
        /English\s*(level|difficulty)\s*[A-C][12]/gi,
        /level\s*[A-C][12]\s*English/gi,
        /[A-C][12]\s*(level|English)/gi,
        /This is (an? )?(simple|basic|intermediate|advanced|proficiency) level text/gi,
        /written in (simple|basic|intermediate|advanced|proficiency) English/gi,
        /for (beginner|elementary|intermediate|advanced|proficiency) level/gi
    ];
    
    let cleanedText = text;
    levelPatterns.forEach(pattern => {
        cleanedText = cleanedText.replace(pattern, '');
    });
    
    cleanedText = cleanedText.replace(/\s+/g, ' ').replace(/\s\./g, '.').trim();
    
    return cleanedText;
}

// ========== SUMMARIZE PAGE FUNCTIONALITY ==========

async function summarizePageContent(apiKey, targetLevel) {
    try {
        const textContent = extractMainContent();
        
        if (!textContent.trim()) {
            throw new Error('No readable text content found on this page');
        }
        
        const summary = await createSummary(textContent, targetLevel, apiKey);
        downloadSummaryAsText(summary, targetLevel);
        
        return { success: true, summaryLength: summary.length };
        
    } catch (error) {
        console.error('Content summarization error:', error);
        return { success: false, error: error.message };
    }
}

async function createSummary(textContent, targetLevel, apiKey) {
    const wordCount = textContent.split(/\s+/).length;
    const targetWordCount = wordCount > 500 ? '500-600' : 'maximum 100';
    const temperature = getTemperatureForLevel(targetLevel);
    
    const prompt = `Create a ${targetWordCount} word summary of the following text.

${getEnhancedLevelInstructions(targetLevel)}

CRITICAL: Do NOT mention English levels or difficulty in the summary.

Text to summarize:
"${textContent.substring(0, 12000)}"

Summary:`;

    try {
        const response = await fetch('https://api.openai.com/v1/chat/completions', {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'Authorization': `Bearer ${apiKey}`
            },
            body: JSON.stringify({
                model: 'gpt-3.5-turbo',
                messages: [
                    {
                        role: 'system',
                        content: `You are a professional summarizer that creates concise summaries. Do not mention difficulty levels in your output.`
                    },
                    {
                        role: 'user',
                        content: prompt
                    }
                ],
                max_tokens: 800,
                temperature: temperature,
                top_p: 0.9
            })
        });
        
        if (!response.ok) {
            const errorData = await response.json();
            throw new Error(`API Error: ${errorData.error?.message || 'Unknown error'}`);
        }
        
        const data = await response.json();
        let summary = data.choices[0].message.content.trim();
        
        summary = removeLevelMentions(summary);
        
        return summary;
        
    } catch (error) {
        console.error('OpenAI Summary Error:', error);
        throw new Error(`Failed to create summary: ${error.message}`);
    }
}

function downloadSummaryAsText(summary, targetLevel) {
    const websiteName = document.title.replace(/[^a-zA-Z0-9]/g, '_').substring(0, 30);
    const filename = `${websiteName}_${targetLevel}_summary.txt`;
    
    const textContent = `
PAGE SUMMARY
============

Source: ${document.title}
URL: ${window.location.href}
CEFR Level: ${targetLevel}
Generated: ${new Date().toLocaleString()}

SUMMARY:
${summary}

---
Generated by Make it easy! Chrome Extension
    `;
    
    const blob = new Blob([textContent], { type: 'text/plain' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
}

// ========== UTILITY FUNCTIONS ==========

// Check if element is visible
function isVisible(element) {
    const style = window.getComputedStyle(element);
    return style.display !== 'none' && 
           style.visibility !== 'hidden' && 
           style.opacity !== '0' &&
           element.offsetWidth > 0 &&
           element.offsetHeight > 0;
}

// Extract main content from the page
function extractMainContent() {
    const contentSelectors = [
        'main',
        'article',
        '[role="main"]',
        '.content',
        '.main-content',
        '.post-content',
        '.article-content',
        '.story-content',
        '.entry-content'
    ];
    
    let mainContent = '';
    
    for (const selector of contentSelectors) {
        const element = document.querySelector(selector);
        if (element && getTextContentLength(element) > 100) {
            mainContent = element.textContent;
            break;
        }
    }
    
    if (!mainContent || mainContent.length < 100) {
        const body = document.body.cloneNode(true);
        
        const excludeSelectors = [
            'nav', 'header', 'footer', '.nav', '.header', '.footer', 
            '.menu', '.sidebar', '.ad', '.advertisement', '.banner',
            'script', 'style', 'noscript', 'iframe'
        ];
        excludeSelectors.forEach(selector => {
            const elements = body.querySelectorAll(selector);
            elements.forEach(el => el.remove());
        });
        
        mainContent = body.textContent;
    }
    
    return cleanTextContent(mainContent);
}

// Get text content length
function getTextContentLength(element) {
    return element.textContent.replace(/\s+/g, ' ').trim().length;
}

// Clean text content
function cleanTextContent(text) {
    return text
        .replace(/\s+/g, ' ')
        .replace(/\n+/g, '\n')
        .trim()
        .substring(0, 12000);
}

// Get text nodes from an element
function getTextNodes(element) {
    const textNodes = [];
    
    function findTextNodes(node) {
        if (node.nodeType === Node.TEXT_NODE) {
            textNodes.push(node);
        } else {
            node.childNodes.forEach(findTextNodes);
        }
    }
    
    findTextNodes(element);
    return textNodes;
}

// Reset page to original content with smooth transition
function resetPageContent() {
    if (!isRewritten) return;
    
    originalTexts.forEach(item => {
        item.element.innerHTML = item.originalHTML;
    });
    
    isRewritten = false;
    
    document.body.style.transition = 'opacity 0.3s ease';
    document.body.style.opacity = '0.8';
    setTimeout(() => {
        document.body.style.opacity = '1';
    }, 300);
}