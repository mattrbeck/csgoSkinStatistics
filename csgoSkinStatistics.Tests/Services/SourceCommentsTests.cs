using System.Text.RegularExpressions;
using CSGOSkinAPI.Services;
using Xunit;

namespace csgoSkinStatistics.Tests.Services;

// The comment remover, on the cases that make removing comments from source unsafe to do with a
// pattern: text that only looks like a comment. What it does to the page's real files is checked
// against a parser in the browser test (e2e/inventory.spec.js).
public class SourceCommentsTests
{
    private static string Js(string source) => SourceComments.BlankJs(source);
    private static string Css(string source) => SourceComments.BlankCss(source);
    private static string Html(string source, params string[] kept) => SourceComments.BlankHtml(source, kept);

    private static int Lines(string text) => text.Split('\n').Length;

    [Fact]
    public void AComment_ThatBeginsItsLine_Goes_AndItsLineStays()
    {
        var source = "// one\nconst a = 1;\n  // two, indented\nconst b = 2;\n";

        Assert.Equal("\nconst a=1;\n\nconst b=2;\n", Js(source));
    }

    [Fact]
    public void Indentation_GoesFromCode_AndStaysInATemplatesText()
    {
        var source =
            "function f() {\n" +
            "  if (a) {\n" +
            "\t\treturn `\n" +
            "      <b>\n" +
            "        ${\n" +
            "          a\n" +
            "        }\n" +
            "      </b>`;\n" +
            "  }\n" +
            "}\n";

        var blanked = Js(source);

        Assert.Equal(
            "function f(){\n" +
            "if(a){\n" +
            "return`\n" +
            "      <b>\n" +
            "        ${\n" +
            "a\n" +
            "}\n" +
            "      </b>`;\n" +
            "}\n" +
            "}\n",
            blanked);
        Assert.Equal(Lines(source), Lines(blanked));
    }

    [Fact]
    public void ABlockComment_LeavesEveryLineItCovered()
    {
        var source = "/**\n * Explains.\n */\nfunction f() {}\n";

        var blanked = Js(source);

        Assert.Equal("\n\n\nfunction f(){}\n", blanked);
        Assert.Equal(Lines(source), Lines(blanked));
    }

    [Fact]
    public void ACommentAfterCode_Goes_AndLeavesItsLineBreaks()
    {
        // The line breaks are what might end the statement before it.
        Assert.Equal("const a=1;\nconst b=2;\n", Js("const a = 1; // why\nconst b = /* inline */ 2;\n"));
        Assert.Equal("a\n\n(b)\n", Js("a /* one\n   two\n */ (b)\n"));
        Assert.Equal("return x;\n", Js("return/* this */x;\n"));
    }

    [Theory]
    // White space between two words, or two characters that would run together, is one space.
    [InlineData("a + +b - -c;", "a+ +b- -c;")]
    [InlineData("a ++ + b;", "a++ +b;")]
    [InlineData("a + ++b;", "a+ ++b;")]
    [InlineData("if (x in y) return  typeof z;", "if(x in y)return typeof z;")]
    [InlineData("/x/ in y; a / b;", "/x/ in y;a/b;")]
    [InlineData("1 .toFixed(); a .b;", "1 .toFixed();a.b;")]
    [InlineData("if (a < !--b) c;", "if(a< !--b)c;")]
    [InlineData("class A { static #n = 1; get x() { return '  '; } }", "class A{static #n=1;get x(){return'  ';}}")]
    [InlineData("const t = `  ${ a + b }  ` ;", "const t=`  ${a+b}  `;")]
    public void WhiteSpace_GoesWhereItSeparatesNothing(string source, string sent)
    {
        Assert.Equal(sent, Js(source));
    }

    [Fact]
    public void ALicenceNotice_IsKept()
    {
        const string source = "/*! (c) somebody, MIT */\nconst a=1;\n";

        Assert.Equal(source, Js(source));
        Assert.Equal("/*! kept */\na { b: c }\n", Css("/*! kept */\na { b: c }\n"));
    }

    [Theory]
    // What looks like a comment and is not one.
    [InlineData("const url='https://example.com/a';\n")]
    [InlineData("const s=\"/* not a comment */\";\n")]
    [InlineData("const s='it\\'s // fine';\n")]
    [InlineData("const t=`\n// a line of a template, kept\n/* and this */\n`;\n")]
    [InlineData("const t=`${a?`\n// nested\n`:'}'}\n// still the template\n`;\n")]
    [InlineData("const r=/[/'\"`]/.test(s)?1:2;\n")]
    [InlineData("const r=x.replace(/\\/\\//g,'');\n")]
    [InlineData("return/^[SM]\\d+A\\d+D\\d+$/i.test(s);\n")]
    [InlineData("const half=total/2;const q=(a+b)/c;\n")]
    public void Strings_Templates_AndRegularExpressions_AreNotComments(string source)
    {
        Assert.Equal(source, Js(source));
    }

    [Fact]
    public void ACommentInsideATemplatesExpression_IsCodeAgain()
    {
        var source = "const t = `a${\n// in the expression: code, so a comment\nb}c`;\n";

        Assert.Equal("const t=`a${\n\nb}c`;\n", Js(source));
    }

    [Fact]
    public void AfterATemplateCloses_CommentsAreCommentsAgain()
    {
        var source = "const t = `x`;\n// gone\nconst u = `${a}`;\n// also gone\n";

        Assert.Equal("const t=`x`;\n\nconst u=`${a}`;\n\n", Js(source));
    }

    [Fact]
    public void AnUnclosedQuote_CostsOneLine_NotTheFile()
    {
        // Not valid script, but a scanner that guessed wrong about a quote must recover.
        var source = "const a = 'oops\n// gone\nconst b = 1;\n";

        Assert.Equal("const a='oops\n\nconst b=1;\n", Js(source));
    }

    [Fact]
    public void AStylesheet_LosesItsOwnLineComments_AndItsIndentation()
    {
        var source =
            "/* Explains the rule\n   over two lines. */\n" +
            ".a { color: red; } /* trailing, kept */\n" +
            ".b::after { content: \"/* text */\"; }\n" +
            "  /* indented */ .c { margin: 0; }\n" +
            ".d {\n  transition: opacity 1s,\n    translate 1s;\n}\n";

        var blanked = Css(source);

        Assert.Equal(
            "\n\n" +
            ".a { color: red; } /* trailing, kept */\n" +
            ".b::after { content: \"/* text */\"; }\n" +
            ".c { margin: 0; }\n" +
            ".d {\ntransition: opacity 1s,\ntranslate 1s;\n}\n",
            blanked);
        Assert.Equal(Lines(source), Lines(blanked));
    }

    [Fact]
    public void APage_LosesItsOwnLineComments_ItsIndentation_AndNoLine()
    {
        var source =
            "<!-- Explains the page\n     over two lines. -->\n" +
            "<main>\n" +
            "  <p>text <!-- trailing, kept --></p>\n" +
            "    <!-- indented --> <i>after</i>\n" +
            "\t<path d=\"M1 2\n\t   L3 4\" />\n" +
            "</main>\n";

        var blanked = Html(source);

        Assert.Equal(
            "\n\n" +
            "<main>\n" +
            "<p>text <!-- trailing, kept --></p>\n" +
            "<i>after</i>\n" +
            "<path d=\"M1 2\nL3 4\" />\n" +
            "</main>\n",
            blanked);
        Assert.Equal(Lines(source), Lines(blanked));
    }

    [Fact]
    public void AMarkerThePageIsFoundBy_IsKept()
    {
        var source = "<head>\n  <!--here-->\n  <meta />\n  <!--/here-->\n  <!--not this-->\n</head>";

        Assert.Equal("<head>\n<!--here-->\n<meta />\n<!--/here-->\n\n</head>", Html(source, "<!--here-->", "<!--/here-->"));
    }

    [Fact]
    public void StyleAndScriptWrittenIntoThePage_AreReadAsWhatTheyAre()
    {
        var source =
            "<style>\n" +
            "  /* why */\n" +
            "  .a::after { content: \"<!-- text -->\"; }\n" +
            "</style>\n" +
            "<script>\n" +
            "  // why\n" +
            "  const text = `\n    <!-- kept: a template's lines are its text -->\n  `;\n" +
            "</script>\n" +
            "<noscript>\n  <!-- an ordinary comment again -->\n  <p style=\"top: 0\">x</p>\n</noscript>\n";

        var blanked = Html(source);

        Assert.Equal(
            "<style>\n" +
            "\n" +
            ".a::after { content: \"<!-- text -->\"; }\n" +
            "</style>\n" +
            "<script>\n" +
            "\n" +
            "const text=`\n    <!-- kept: a template's lines are its text -->\n  `;\n" +
            "</script>\n" +
            "<noscript>\n\n<p style=\"top: 0\">x</p>\n</noscript>\n",
            blanked);
        Assert.Equal(Lines(source), Lines(blanked));
    }

    [Theory]
    [InlineData("<pre>\n  kept\n</pre>\n  <p>and so is this</p>")]
    [InlineData("<div>\n  <textarea>\n  kept\n</textarea>\n</div>")]
    public void WhereWhiteSpaceCanBeContent_IndentationIsLeftAlone(string source)
    {
        Assert.Equal(source, Html(source));
    }

    [Fact]
    public void TheShippedPage_KeepsItsLineCount_ItsMarkers_AndGetsSmaller()
    {
        var source = File.ReadAllText(Path.Combine(ShippedFiles(), "index.html"));

        var blanked = Html(source, "<!--link-preview-->", "<!--/link-preview-->");

        Assert.Equal(Lines(source), Lines(blanked));
        Assert.True(blanked.Length < source.Length * 0.8, $"{source.Length} -> {blanked.Length}");
        Assert.Contains("<!--link-preview-->", blanked);
        Assert.Contains("<!--/link-preview-->", blanked);
        Assert.Equal(2, Regex.Matches(blanked, "<!--").Count);
        Assert.DoesNotContain("\n ", blanked.Replace("\n  ", "\n").Split("<script")[0]);
    }

    // The repository's own wwwroot, found from wherever the tests were built to.
    private static string ShippedFiles()
    {
        for (var directory = new DirectoryInfo(AppContext.BaseDirectory); directory != null; directory = directory.Parent)
        {
            var candidate = Path.Combine(directory.FullName, "wwwroot");
            if (File.Exists(Path.Combine(candidate, "index.html"))) return candidate;
        }
        throw new DirectoryNotFoundException("wwwroot was not found above " + AppContext.BaseDirectory);
    }

    [Fact]
    public void TheShippedFiles_KeepTheirLineCount_AndGetSmaller()
    {
        var wwwroot = ShippedFiles();
        var files = Directory.GetFiles(wwwroot, "*.js").Concat(Directory.GetFiles(wwwroot, "*.css")).ToArray();
        Assert.NotEmpty(files);

        foreach (var file in files)
        {
            var source = File.ReadAllText(file);
            var blanked = file.EndsWith(".js", StringComparison.Ordinal) ? Js(source) : Css(source);

            Assert.Equal(Lines(source), Lines(blanked));
            Assert.True(blanked.Length < source.Length * 0.85, $"{Path.GetFileName(file)}: {source.Length} -> {blanked.Length}");
        }
    }
}
