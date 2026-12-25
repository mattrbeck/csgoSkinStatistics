using System.Text;

namespace CSGOSkinAPI.Services
{
    // Takes the comments out of a script or stylesheet before it is sent.
    //
    // The page's files are served as they are written - there is no build step - and they are
    // written with a great many comments: about two bytes in five. A browser has no use for them,
    // and no compressor makes them free.
    //
    // This is not a minifier: it renames nothing and rewrites nothing. One rule makes it safe to
    // run on source nobody has checked by hand: every line stays where it was. A removed comment
    // leaves its line breaks behind, so line 42 of what the browser runs is line 42 of the file,
    // an error reported from a visitor's console points at the source as written, and nothing
    // here ever decides where a statement ends.
    //
    // A comment opening with `/*!` is kept, which is how a licence notice asks to be. In a
    // stylesheet, and in the page, only a comment that begins its line goes.
    //
    // White space goes too, where it separates nothing: what begins or ends a line of code, and in
    // a script what stands beside punctuation. Between two words one space stays, and between two
    // characters that would run together into something else (`a + +b`; see Parts). It is a tenth
    // of a script once compressed. A template literal's text is not code, and keeps every space it
    // was written with.
    //
    // To know that `//` begins a comment the scanner has to know it is not inside a string, a
    // template literal or a regular expression, and telling a regular expression from a division
    // is a guess in any scanner that does not parse (see IsRegexStart). The guess is checked
    // rather than trusted: the browser test compares the tokens of each served script with the
    // tokens of its source and fails on any difference but comments (e2e/inventory.spec.js).
    internal static class SourceComments
    {
        internal static string BlankJs(string source)
        {
            var output = new StringBuilder(source.Length);
            // Where we are: in code, or in the text of a template literal. A `${` inside a template
            // is code again, until the brace that closes it - hence a stack. Each code frame counts
            // the braces open within it, so it knows which `}` is its own.
            var frames = new Stack<int>();
            const int TemplateText = -1;
            frames.Push(0);

            var previous = '\0';        // the last character of code that was not whitespace
            var previousWord = "";      // and the word it ended, if it ended one
            var afterRegex = false;     // whether that was the end of a regular expression
            var apart = false;          // white space, or a comment, came since on this line

            var i = 0;
            while (i < source.Length)
            {
                var c = source[i];

                if (frames.Peek() == TemplateText)
                {
                    if (c == '\\' && i + 1 < source.Length)
                    {
                        Copy(2);
                    }
                    else if (c == '`')
                    {
                        frames.Pop();
                        Copy(1);
                        previous = '`';
                        previousWord = "";
                    }
                    else if (c == '$' && Next(1) == '{')
                    {
                        Copy(2);
                        frames.Push(0);
                        previous = '{';
                        previousWord = "";
                    }
                    else
                    {
                        Copy(1);
                    }
                    continue;
                }

                if (c is ' ' or '\t' or '\r' or '\n')
                {
                    if (c == '\n') output.Append('\n');
                    apart = c != '\n' && (apart || output.Length > 0 && output[^1] != '\n');
                    i++;
                    continue;
                }

                if (c == '/' && Next(1) == '/')
                {
                    var end = source.IndexOf('\n', i);
                    if (end < 0) end = source.Length;
                    i = end;
                    continue;
                }

                if (c == '/' && Next(1) == '*')
                {
                    var close = source.IndexOf("*/", i + 2, StringComparison.Ordinal);
                    var end = close < 0 ? source.Length : close + 2;
                    if (Next(2) == '!')
                    {
                        Copy(end - i);
                        continue;
                    }
                    apart = output.Length > 0 && output[^1] != '\n';
                    for (; i < end; i++)
                    {
                        if (source[i] != '\n') continue;
                        output.Append('\n');
                        apart = false;
                    }
                    continue;
                }

                if (apart && Parts(c)) output.Append(' ');
                apart = false;

                if (c is '\'' or '"')
                {
                    CopyQuoted(c);
                    previous = c;
                    previousWord = "";
                    continue;
                }

                if (c == '`')
                {
                    Copy(1);
                    frames.Push(TemplateText);
                    continue;
                }

                if (c == '/' && IsRegexStart(previous, previousWord))
                {
                    CopyRegex();
                    previous = '/';
                    previousWord = "";
                    afterRegex = true;
                    continue;
                }

                if (c == '{')
                {
                    frames.Push(frames.Pop() + 1);
                }
                else if (c == '}')
                {
                    var depth = frames.Pop();
                    // The brace that closes a `${`: back to the template's text.
                    if (depth > 0 || frames.Count == 0) frames.Push(Math.Max(0, depth - 1));
                }

                if (IsWordCharacter(c))
                {
                    var start = i;
                    while (i < source.Length && IsWordCharacter(source[i])) i++;
                    output.Append(source, start, i - start);
                    afterRegex = false;
                    previousWord = source[start..i];
                    previous = source[i - 1];
                    continue;
                }

                previous = c;
                previousWord = "";
                afterRegex = false;
                Copy(1);
            }
            return output.ToString();

            // Whether the space there was between the last of the code and `next` has to stay: they
            // are two words, or two of a character that means something else doubled, or a regular
            // expression and a word that would be taken for its flags, or a number and a full stop
            // that would be taken for its decimal point.
            bool Parts(char next)
            {
                if (IsWordCharacter(next) || next is '\\' or '#')
                    return previousWord.Length > 0 || previous is '\\' || afterRegex;
                return next switch
                {
                    '+' or '-' => previous == next,
                    '/' or '*' => previous == '/',
                    '!' => previous == '<',
                    '.' => previousWord.Length > 0 && char.IsAsciiDigit(previousWord[0]),
                    _ => false,
                };
            }

            char Next(int offset) => i + offset < source.Length ? source[i + offset] : '\0';

            // Copies `count` characters as they are.
            void Copy(int count)
            {
                count = Math.Min(source.Length - i, count);
                output.Append(source, i, count);
                i += count;
            }

            // A '...' or "..." string, escapes included. It ends at the end of its line whether or
            // not it was closed, so that a quote this scanner misread cannot swallow the file.
            void CopyQuoted(char quote)
            {
                var at = i + 1;
                while (at < source.Length && source[at] != quote && source[at] != '\n')
                {
                    at += source[at] == '\\' && at + 1 < source.Length && source[at + 1] != '\n' ? 2 : 1;
                }
                Copy(Math.Min(source.Length, at + 1) - i);
            }

            // A /regular expression/. A `/` inside a [class] does not end it. Ends with its line,
            // for the same reason a string does.
            void CopyRegex()
            {
                var at = i + 1;
                var inClass = false;
                while (at < source.Length && source[at] != '\n' && (inClass || source[at] != '/'))
                {
                    if (source[at] == '\\' && at + 1 < source.Length && source[at + 1] != '\n') at++;
                    else if (source[at] == '[') inClass = true;
                    else if (source[at] == ']') inClass = false;
                    at++;
                }
                Copy(Math.Min(source.Length, at + 1) - i);
            }
        }

        private static bool IsWordCharacter(char c) => char.IsLetterOrDigit(c) || c is '_' or '$';

        // After these words a `/` opens a regular expression; after any other word, or a number,
        // it divides.
        private static readonly HashSet<string> WordsBeforeARegex = new(StringComparer.Ordinal)
        {
            "return", "typeof", "instanceof", "in", "of", "new", "delete", "void", "throw", "case",
            "do", "else", "yield", "await",
        };

        // Whether a `/` here begins a regular expression, going by what came before it: a value
        // (a name, a number, a closing bracket) is divided; anything else is waiting for a value,
        // and gets a regular expression. `)` and `}` are the two a parser would have to think
        // about; they are taken to end a value, which is what they do in this codebase.
        private static bool IsRegexStart(char previous, string previousWord)
        {
            if (previousWord.Length > 0) return WordsBeforeARegex.Contains(previousWord);
            return previous is '\0' or '(' or ',' or '=' or ':' or '[' or '!' or '&' or '|' or '?'
                or '{' or ';' or '+' or '-' or '*' or '%' or '<' or '>' or '~' or '^';
        }

        // A stylesheet is simpler: outside a string, `/*` begins a comment and nothing else does.
        // The page itself: its own comments, and those of the style and the scripts written into
        // it, by the same two rules as above. A comment named in `kept` stays whatever it says:
        // that is how the page marks a place for the server to find.
        //
        // And the indentation of its markup, which is most of what is left to take: the page is
        // nested deep, and white space that begins a line of markup is drawn as the line break
        // before it would be. Not on a page with a <pre> or a <textarea>, where it is content.
        internal static string BlankHtml(string source, params string[] kept)
        {
            var output = new StringBuilder(source.Length);
            var dedent = !Regex.IsMatch(source, "<(pre|textarea)[\\s>]", RegexOptions.IgnoreCase);
            var i = 0;
            while (i < source.Length)
            {
                if (At("<!--"))
                {
                    var close = source.IndexOf("-->", i + 4, StringComparison.Ordinal);
                    var end = close < 0 ? source.Length : close + 3;
                    var comment = source[i..end];
                    if (LineIsBlank() && Array.IndexOf(kept, comment) < 0)
                    {
                        TrimLine();
                        output.Append('\n', comment.Count(c => c == '\n'));
                    }
                    else
                    {
                        output.Append(comment);
                    }
                    i = end;
                    continue;
                }

                var style = At("<style");
                if (style || At("<script"))
                {
                    var name = style ? "style" : "script";
                    var open = source.IndexOf('>', i);
                    var close = open < 0 ? -1 : source.IndexOf("</" + name, open, StringComparison.OrdinalIgnoreCase);
                    if (close >= 0 && (source[i + name.Length + 1] is '>' || char.IsWhiteSpace(source[i + name.Length + 1])))
                    {
                        output.Append(source, i, open + 1 - i);
                        var inner = source[(open + 1)..close];
                        output.Append(style ? BlankCss(inner) : BlankJs(inner));
                        i = close;
                        continue;
                    }
                }

                var c = source[i++];
                if (dedent && c is ' ' or '\t' && (output.Length == 0 || output[^1] == '\n')) continue;
                output.Append(c);
            }
            return output.ToString();

            bool At(string text) => string.Compare(source, i, text, 0, text.Length, StringComparison.OrdinalIgnoreCase) == 0;

            bool LineIsBlank()
            {
                for (var at = output.Length - 1; at >= 0 && output[at] != '\n'; at--)
                {
                    if (!char.IsWhiteSpace(output[at])) return false;
                }
                return true;
            }

            void TrimLine()
            {
                while (output.Length > 0 && output[^1] is ' ' or '\t') output.Length--;
            }
        }

        internal static string BlankCss(string source)
        {
            var output = new StringBuilder(source.Length);
            var lineStart = 0;
            var lineIsBlank = true;

            var i = 0;
            while (i < source.Length)
            {
                var c = source[i];
                if (lineIsBlank && c is ' ' or '\t')
                {
                    i++; // indentation
                    continue;
                }

                if (c == '/' && i + 1 < source.Length && source[i + 1] == '*')
                {
                    var close = source.IndexOf("*/", i + 2, StringComparison.Ordinal);
                    var end = close < 0 ? source.Length : close + 2;
                    var kept = i + 2 < source.Length && source[i + 2] == '!';
                    if (lineIsBlank && !kept)
                    {
                        output.Length = lineStart;
                        for (var at = i; at < end; at++)
                        {
                            if (source[at] == '\n') output.Append('\n');
                        }
                        lineStart = output.Length;
                        i = end;
                    }
                    else
                    {
                        Copy(end - i);
                    }
                    continue;
                }

                if (c is '\'' or '"')
                {
                    var at = i + 1;
                    while (at < source.Length && source[at] != c && source[at] != '\n')
                    {
                        at += source[at] == '\\' && at + 1 < source.Length ? 2 : 1;
                    }
                    Copy(Math.Min(source.Length, at + 1) - i);
                    continue;
                }

                Copy(1);
            }
            return output.ToString();

            void Copy(int count)
            {
                var end = Math.Min(source.Length, i + count);
                for (; i < end; i++)
                {
                    var ch = source[i];
                    output.Append(ch);
                    if (ch == '\n')
                    {
                        lineStart = output.Length;
                        lineIsBlank = true;
                    }
                    else if (!char.IsWhiteSpace(ch))
                    {
                        lineIsBlank = false;
                    }
                }
            }
        }
    }
}
