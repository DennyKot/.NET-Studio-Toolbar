using Demo.App;

namespace Demo.Tests;

public class PointerServiceTests
{
    [Fact]
    public void MoveTo_UpdatesPosition_WhenCalled()
    {
        var sut = new PointerService();

        sut.MoveTo(3, 4);

        Assert.Equal((3, 4), (sut.X, sut.Y));
    }

    [Theory]
    [InlineData(0, 0)]
    [InlineData(-5, 7)]
    [InlineData(100, 200)]
    public void MoveTo_StoresCoordinates_ForAnyValues(int x, int y)
    {
        var sut = new PointerService();

        sut.MoveTo(x, y);

        Assert.Equal(x, sut.X);
        Assert.Equal(y, sut.Y);
    }

    [Fact]
    public void MoveTo_ResetsToOrigin_Intentionally()
    {
        var sut = new PointerService();
        sut.MoveTo(1, 1);

        sut.MoveTo(0, 0);

        Assert.Equal(1, sut.X); // deliberately failing, to demo "Rerun failed tests"
    }
}
