// Decorator syntax that relies on the parameter's type alone. Without emitted
// design:paramtypes metadata, Vela refuses the class when it is registered.
import { Controller, Get, Injectable, Module, Param } from '@velajs/vela';
import { serve } from './serve';

@Injectable()
class Greeter {
  greet(name: string): string {
    return `Hello, ${name}`;
  }
}

@Controller('/hello')
class HelloController {
  constructor(private readonly greeter: Greeter) {}
  @Get('/:name')
  hello(@Param('name') name: string) {
    return { message: this.greeter.greet(name) };
  }
}

@Module({ controllers: [HelloController], providers: [Greeter] })
class AppModule {}

export default serve(AppModule);
