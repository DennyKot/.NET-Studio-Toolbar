namespace Demo.App;

public interface IPointerService
{
    int X { get; }
    int Y { get; }
    void MoveTo(int x, int y);
}

public class PointerService : IPointerService
{
    public int X { get; private set; }
    public int Y { get; private set; }

    public void MoveTo(int x, int y) => (X, Y) = (x, y);
}

public interface INotifier
{
    void Notify(string message);
}

public class ConsoleNotifier : INotifier
{
    public void Notify(string message) => Console.WriteLine(message);
}

public class EmailNotifier : INotifier
{
    public void Notify(string message) => Console.WriteLine($"[mail] {message}");
}
